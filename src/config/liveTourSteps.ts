import { ActiveTab, AppFeatureId } from '../types';

export type LiveTourTrackId =
  | 'full'
  | 'add_expense'
  | 'split_expenses'
  | 'add_investment'
  | 'profile_hub'
  | 'csv_import'
  | 'settings_hub'
  | 'customizations'
  | 'cockpit'
  | 'accounts'
  | 'investments'
  | 'analytics_tools';

export type LiveTourModalId =
  | 'transaction'
  | 'create_group'
  | 'profile_hub'
  | 'settings'
  | 'customize'
  | 'trade'
  | 'investment_csv'
  | null;

export interface LiveTourStep {
  id: string;
  track: Exclude<LiveTourTrackId, 'full'>;
  category: string;
  title: string;
  description: string;
  tip?: string;
  targetSelector: string;
  tab: ActiveTab;
  modal?: LiveTourModalId;
  settingsSection?:
    | 'all'
    | 'profile'
    | 'customize'
    | 'theme'
    | 'csv_engine'
    | 'security'
    | 'bank_accounts';
  customizeSection?: 'navigation' | 'home' | 'analytics' | 'networth' | 'investments' | 'defaults';
  requiredFeature?: AppFeatureId;
  preferPlacement?: 'top' | 'bottom' | 'center';
  padding?: number;
  advanceOnTargetClick?: boolean;
}

export interface LiveTourTrackMeta {
  id: LiveTourTrackId;
  title: string;
  subtitle: string;
  stepCount: number;
  badge: string;
  group: 'workflow' | 'module';
}

export const ALL_LIVE_TOUR_STEPS: LiveTourStep[] = [
  // Track 1: How to Add an Expense (5 real UI steps)
  {
    id: 'expense_fab',
    track: 'add_expense',
    category: 'Step-by-Step · Add Expense',
    title: '1. Tap the "+" Action Button',
    description:
      'From any main tab, tap the green "+" button in the center of the bottom bar to open the transaction recorder.',
    tip: 'You can tap "+" right now or press Next to open the Expense form automatically.',
    targetSelector: '[data-tour="add-transaction-fab"]',
    tab: 'home',
    modal: null,
    requiredFeature: 'expense_entry',
    preferPlacement: 'top',
    padding: 10,
    advanceOnTargetClick: true,
  },
  {
    id: 'expense_type',
    track: 'add_expense',
    category: 'Step-by-Step · Add Expense',
    title: '2. Choose Expense, Income, or Transfer',
    description:
      'Select Expense for purchases, Income for salary or refunds, or Transfer when moving money between your own bank accounts or wallets.',
    tip: 'Self-transfers move balances cleanly without inflating your monthly spending charts.',
    targetSelector: '[data-tour="tx-type-tabs"]',
    tab: 'home',
    modal: 'transaction',
    requiredFeature: 'expense_entry',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'expense_amount',
    track: 'add_expense',
    category: 'Step-by-Step · Add Expense',
    title: '3. Enter Rupee Amount or Quick Chips',
    description:
      'Type any amount formatted in Indian Rupees (₹), or tap the +100, +500, +1k, +2k, and +5k quick chips below to add amounts in one tap.',
    targetSelector: '[data-tour="tx-amount-input"]',
    tab: 'home',
    modal: 'transaction',
    requiredFeature: 'expense_entry',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'expense_account_category',
    track: 'add_expense',
    category: 'Step-by-Step · Add Expense',
    title: '4. Pick Payment Account & Category',
    description:
      'Tap the left tile to choose which Bank Account, Credit Card, or Cash Wallet paid, and tap the right tile to assign a Category for budget tracking.',
    targetSelector: '[data-tour="tx-account-category"]',
    tab: 'home',
    modal: 'transaction',
    requiredFeature: 'expense_entry',
    preferPlacement: 'top',
    padding: 8,
  },
  {
    id: 'expense_save',
    track: 'add_expense',
    category: 'Step-by-Step · Add Expense',
    title: '5. Tap Save Transaction',
    description:
      'Once your note or tags are ready, tap Save Transaction. Your account passbook, monthly budget meters, and Net Liquid Wealth update immediately.',
    tip: 'Tap Save Transaction to record your entry, or tap Done to finish this Add Expense guide.',
    targetSelector: '[data-tour="tx-save-button"]',
    tab: 'home',
    modal: 'transaction',
    requiredFeature: 'expense_entry',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 2: Split Expense Interactive Walkthrough (5 real UI steps)
  {
    id: 'split_overview',
    track: 'split_expenses',
    category: 'Step-by-Step · Split Expense',
    title: '1. Group Totals, Sync Status & Folders',
    description:
      'See combined group spending and active groups at a glance. Use the tabs below to switch between Active, Archived, and Deleted groups (with Restore & Permanent Purge).',
    targetSelector: '[data-tour="split-summary-cards"]',
    tab: 'split_expenses',
    modal: null,
    requiredFeature: 'split_expenses',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'split_create_trigger',
    track: 'split_expenses',
    category: 'Step-by-Step · Split Expense',
    title: '2. Tap "Create Group" (or "Join Group")',
    description:
      'Tap Create Group to start a new trip or flat ledger, or tap Join Group to enter a constant 8-character invite code shared by a friend.',
    tip: 'Tap Create Group directly or press Next to open the group creator.',
    targetSelector: '[data-tour="split-create-group-btn"]',
    tab: 'split_expenses',
    modal: null,
    requiredFeature: 'split_expenses',
    preferPlacement: 'bottom',
    padding: 8,
    advanceOnTargetClick: true,
  },
  {
    id: 'split_group_basics',
    track: 'split_expenses',
    category: 'Step-by-Step · Split Expense',
    title: '3. Name the Group & Pick a Color Theme',
    description:
      'Enter a recognizable group name (like Goa Trip or Flat 402), add an optional description, and choose a color badge so bills are easy to spot.',
    targetSelector: '[data-tour="create-group-basics"]',
    tab: 'split_expenses',
    modal: 'create_group',
    requiredFeature: 'split_expenses',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'split_group_members',
    track: 'split_expenses',
    category: 'Step-by-Step · Split Expense',
    title: '4. Add Friends or Link Debt Contacts',
    description:
      'Select existing contacts or tap Quick Add Contact. Every member gets a pending slot—so when they join later via your Secret Link, their balances merge automatically without duplicates.',
    targetSelector: '[data-tour="create-group-members"]',
    tab: 'split_expenses',
    modal: 'create_group',
    requiredFeature: 'split_expenses',
    preferPlacement: 'top',
    padding: 8,
  },
  {
    id: 'split_group_save',
    track: 'split_expenses',
    category: 'Step-by-Step · Split Expense',
    title: '5. Create Group & Add Split Bills',
    description:
      'Tap Create Group to launch the group. Inside, tap "+ Expense" to split bills by Equal, ₹ Exact, %, or Shares, share your constant Secret Link, and sync your share straight to Passbook & Debts.',
    targetSelector: '[data-tour="create-group-submit"]',
    tab: 'split_expenses',
    modal: 'create_group',
    requiredFeature: 'split_expenses',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 3: Adding Investments Interactive Walkthrough (5 real UI steps)
  {
    id: 'inv_open_trade_desk',
    track: 'add_investment',
    category: 'Step-by-Step · Adding Investments',
    title: '1. Open Trade Desk (or "+ Add Asset")',
    description:
      'Tap Trade Stocks to record a Buy or Sell trade with automatic Indian statutory charges and bank-to-demat transfers, or use "+ Add Asset" on the right for Bonds, SGBs, and PF.',
    tip: 'Tap Trade Stocks now or press Next to open the Trade & Investment Desk.',
    targetSelector: '[data-tour="investments-trade-btn"]',
    tab: 'investments',
    modal: null,
    requiredFeature: 'investments',
    preferPlacement: 'bottom',
    padding: 8,
    advanceOnTargetClick: true,
  },
  {
    id: 'inv_trade_mode_asset',
    track: 'add_investment',
    category: 'Step-by-Step · Adding Investments',
    title: '2. Choose BUY / SELL & Asset Class',
    description:
      'Pick BUY (Invest) or SELL (Redeem), then choose between Equities / Stocks or Mutual Funds (Monthly SIP or One-Time Lumpsum).',
    targetSelector: '[data-tour="trade-header-switches"]',
    tab: 'investments',
    modal: 'trade',
    requiredFeature: 'investments',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'inv_trade_asset_picker',
    track: 'add_investment',
    category: 'Step-by-Step · Adding Investments',
    title: '3. Select Holding or Enter Ticker / Scheme',
    description:
      'Choose an existing portfolio holding or pick "-- Enter New Asset --" to quick-pick popular NSE/BSE stocks or AMFI Mutual Fund schemes offline, then fill Quantity & Price/NAV.',
    tip: 'You can also toggle "With Charges & Taxes" vs "Without Charges (Clean)" right above.',
    targetSelector: '[data-tour="trade-asset-picker"]',
    tab: 'investments',
    modal: 'trade',
    requiredFeature: 'investments',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'inv_trade_accounts',
    track: 'add_investment',
    category: 'Step-by-Step · Adding Investments',
    title: '4. Link Funding Bank & Demat Accounts',
    description:
      'Select your payment Bank Account and Target Demat Account. FinSync logs a clean double-entry transfer and optionally records STT, stamp duty, and brokerage in expense analytics.',
    targetSelector: '[data-tour="trade-settlement-accounts"]',
    tab: 'investments',
    modal: 'trade',
    requiredFeature: 'investments',
    preferPlacement: 'top',
    padding: 8,
  },
  {
    id: 'inv_trade_contract',
    track: 'add_investment',
    category: 'Step-by-Step · Adding Investments',
    title: '5. Review Live Contract Note & Confirm',
    description:
      'Verify Gross Value, STT/GST/Stamp Duty, Break-Even selling price (or realized P&L on Sell), and Net Cash Impact—then tap Confirm & Execute Order.',
    targetSelector: '[data-tour="trade-contract-note"]',
    tab: 'investments',
    modal: 'trade',
    requiredFeature: 'investments',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 4: Profile Hub Interactive Walkthrough (4 real UI steps)
  {
    id: 'profile_avatar_entry',
    track: 'profile_hub',
    category: 'Step-by-Step · Profile Hub',
    title: '1. Tap Your Profile Avatar on Home',
    description:
      'From the Home cockpit, tap your circular profile photo or initials in the top-left corner to open your Profile Hub.',
    tip: 'Tap your avatar now or press Next to launch Profile Hub.',
    targetSelector: '[data-tour="header-profile-avatar"]',
    tab: 'home',
    modal: null,
    preferPlacement: 'bottom',
    padding: 8,
    advanceOnTargetClick: true,
  },
  {
    id: 'profile_card_cropper',
    track: 'profile_hub',
    category: 'Step-by-Step · Profile Hub',
    title: '2. Photo Upload, Cropper & Identity Card',
    description:
      'Tap your enlarged avatar or "Upload New Photo" to crop and compress a profile picture locally, view your name and tagline, or tap Edit Profile.',
    targetSelector: '[data-tour="profile-hub-card"]',
    tab: 'home',
    modal: 'profile_hub',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'profile_google_auth',
    track: 'profile_hub',
    category: 'Step-by-Step · Profile Hub',
    title: '3. Connect Google Sign-In & Cloud Identity',
    description:
      'Sign in with Google here to enable encrypted Google Drive backups and real-time Firestore Split Expense group syncing across your devices.',
    targetSelector: '[data-tour="profile-hub-auth"]',
    tab: 'home',
    modal: 'profile_hub',
    preferPlacement: 'top',
    padding: 8,
  },
  {
    id: 'profile_topbar_actions',
    track: 'profile_hub',
    category: 'Step-by-Step · Profile Hub',
    title: '4. Quick Theme Switch & Full Profile Editor',
    description:
      'Flip Light/Dark mode instantly using the top-right Sun/Moon button, jump to Edit in Settings, or scroll down anytime to submit Support & Feedback.',
    targetSelector: '[data-tour="profile-hub-topbar-actions"]',
    tab: 'home',
    modal: 'profile_hub',
    preferPlacement: 'bottom',
    padding: 8,
  },

  // Track 5: CSV Import Interactive Walkthrough (4 real UI steps)
  {
    id: 'csv_passbook_actions',
    track: 'csv_import',
    category: 'Step-by-Step · CSV Import',
    title: '1. Export or Import Passbook CSV',
    description:
      'In Settings → Passbook CSV Engine, export a clean spreadsheet backup anytime or upload a Passbook CSV. FinSync detects duplicates automatically before writing rows.',
    targetSelector: '[data-tour="settings-csv-actions"]',
    tab: 'home',
    modal: 'settings',
    settingsSection: 'csv_engine',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'csv_passbook_schema',
    track: 'csv_import',
    category: 'Step-by-Step · CSV Import',
    title: '2. Match Required Passbook Columns',
    description:
      'Verify your CSV uses these column headers—Date, Category, Amount, Note, Type, Payment mode, To payment Mode, Tags—for clean Expense, Income, and Transfer mapping.',
    targetSelector: '[data-tour="settings-csv-schema"]',
    tab: 'home',
    modal: 'settings',
    settingsSection: 'csv_engine',
    preferPlacement: 'top',
    padding: 8,
  },
  {
    id: 'csv_inv_accounts',
    track: 'csv_import',
    category: 'Step-by-Step · CSV Import',
    title: '3. Portfolio CSV: Pick Bank & Demat Accounts',
    description:
      'For Stocks or Mutual Funds CSVs, switch tabs at the top, then select your Settlement Bank Account and Target Demat Account so buys/sells sync double-entry transfers.',
    targetSelector: '[data-tour="inv-csv-accounts"]',
    tab: 'investments',
    modal: 'investment_csv',
    requiredFeature: 'investments',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'csv_inv_upload',
    track: 'csv_import',
    category: 'Step-by-Step · CSV Import',
    title: '4. Download Sample CSV & Upload File',
    description:
      'Grab the sample Stocks or Mutual Funds CSV template to inspect formatting, drop your broker trade file (Zerodha, Groww, CAMS, KFintech), and tap Import at the bottom.',
    targetSelector: '[data-tour="inv-csv-upload-zone"]',
    tab: 'investments',
    modal: 'investment_csv',
    requiredFeature: 'investments',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 6: Settings Hub Interactive Walkthrough (4 real UI steps)
  {
    id: 'settings_profile_hero',
    track: 'settings_hub',
    category: 'Step-by-Step · Settings',
    title: '1. Edit Primary Profile & Identity',
    description:
      'At the top of Settings, tap your Profile Card or "Edit Profile" to update your display name, tagline, email, and avatar photo.',
    targetSelector: '[data-tour="settings-profile-card"]',
    tab: 'home',
    modal: 'settings',
    settingsSection: 'all',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'settings_customization_menu',
    track: 'settings_hub',
    category: 'Step-by-Step · Settings',
    title: '2. Customization, Feature Lock & Themes',
    description:
      'Expand this group to customize bottom navigation tabs & widgets, toggle Feature Lock modules, change Light/Dark/AMOLED themes, configure Net Liquid Wealth, or manage Categories.',
    targetSelector: '[data-tour="settings-customization-group"]',
    tab: 'home',
    modal: 'settings',
    settingsSection: 'all',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'settings_security_bank_cards',
    track: 'settings_hub',
    category: 'Step-by-Step · Settings',
    title: '3. App Lock & Bank / Card Security',
    description:
      'Set a 4-digit PIN with Biometric Lock under App Lock, and add, edit, archive, or configure Credit Card limits inside Bank Settings.',
    targetSelector: '[data-tour="settings-security-banks"]',
    tab: 'home',
    modal: 'settings',
    settingsSection: 'all',
    preferPlacement: 'top',
    padding: 8,
  },
  {
    id: 'settings_backups_csv_audit',
    track: 'settings_hub',
    category: 'Step-by-Step · Settings',
    title: '4. AES-256 Backups, CSV Engine & Maintenance',
    description:
      'Open Encrypted AES-256 & Google Drive Backups, launch the Passbook CSV Engine, run Ledger Balance Recalculation in Maintenance, or revisit Help & Live Tours below.',
    targetSelector: '[data-tour="settings-data-maintenance"]',
    tab: 'home',
    modal: 'settings',
    settingsSection: 'all',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 7: Customisations Interactive Walkthrough (4 real UI steps)
  {
    id: 'custom_theme_modes',
    track: 'customizations',
    category: 'Step-by-Step · Customisations',
    title: '1. Pick Dark, AMOLED Pure Black, Light, or Auto',
    description:
      'Under Settings → Theme & Visual Styling, switch between Slate Dark, 100% pitch-black AMOLED (#000000), crisp Light Paper, or System Auto with an instant live preview.',
    targetSelector: '[data-tour="settings-theme-options"]',
    tab: 'home',
    modal: 'settings',
    settingsSection: 'theme',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'custom_nav_presets',
    track: 'customizations',
    category: 'Step-by-Step · Customisations',
    title: '2. Customize Your 4-Slot Bottom Bar',
    description:
      'Apply a one-tap layout preset (Core Finance, Split Bills & Trips, Debts Ledger, or Portfolio Trader) or swap & reorder any of the 4 pinned bottom tabs below.',
    targetSelector: '[data-tour="customize-nav-presets"]',
    tab: 'home',
    modal: 'customize',
    customizeSection: 'navigation',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'custom_dashboard_widgets',
    track: 'customizations',
    category: 'Step-by-Step · Customisations',
    title: '3. Show, Hide & Reorder Dashboard Cards',
    description:
      'Use the eye icon to toggle Home widgets on or off and arrows to reorder them. Switch the sub-tabs above to also customize Analytics, Net Worth, and Investment card decks.',
    targetSelector: '[data-tour="customize-widgets-list"]',
    tab: 'home',
    modal: 'customize',
    customizeSection: 'home',
    preferPlacement: 'top',
    padding: 8,
  },
  {
    id: 'custom_defaults_save',
    track: 'customizations',
    category: 'Step-by-Step · Customisations',
    title: '4. Set Transaction Defaults & Save',
    description:
      'Pre-select your go-to Payment Account, Expense/Income categories, and Verified Fund tick style—then tap Save Preferences at the top or bottom to apply everywhere.',
    targetSelector: '[data-tour="customize-defaults-section"]',
    tab: 'home',
    modal: 'customize',
    customizeSection: 'defaults',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 8: Home Cockpit & Universal Navigation
  {
    id: 'cockpit_liquid_wealth',
    track: 'cockpit',
    category: 'Home Cockpit',
    title: 'Net Liquid Wealth Card',
    description:
      'Shows your true spendable cash: Bank + Cash + Demat Cash minus Credit Card dues. Tap Configure to choose which accounts count as liquid.',
    targetSelector: '[data-tour="home-liquid-wealth"]',
    tab: 'home',
    modal: null,
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'cockpit_search',
    track: 'cockpit',
    category: 'Quick Discovery',
    title: 'Universal Command Search (⌘K)',
    description:
      'Tap Search (or press ⌘K / Ctrl+K) anytime to find any transaction, bank account, stock holding, or quick shortcut instantaneously.',
    targetSelector: '[data-tour="header-search"]',
    tab: 'home',
    modal: null,
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'cockpit_bottom_nav',
    track: 'cockpit',
    category: 'Navigation Bar',
    title: 'Customizable 4-Slot Bottom Bar',
    description:
      'Switch rapidly between your 4 pinned modules. You can swap any slot (e.g. Split Exp, Debts, or Net Worth) in Settings → Customize.',
    targetSelector: '[data-tour="nav-tabs-bar"]',
    tab: 'home',
    modal: null,
    preferPlacement: 'top',
    padding: 6,
  },

  // Track 9: Accounts, Cards & Passbooks
  {
    id: 'accounts_balance',
    track: 'accounts',
    category: 'Banking & Cards',
    title: 'Liquid Cash vs Credit Outstanding',
    description:
      'Inspect combined Bank & Cash balances alongside Credit Card dues. Tap the gear button here anytime to add or reorder accounts.',
    targetSelector: '[data-tour="accounts-net-balance"]',
    tab: 'accounts',
    modal: null,
    requiredFeature: 'accounts',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'accounts_passbooks',
    track: 'accounts',
    category: 'Banking & Cards',
    title: 'Banks, Credit Cards & Wallets',
    description:
      'Expand any group and tap an account to open its line-by-line running Passbook, monitor the 30% Credit Card utilization guard, or Reconcile Balance.',
    targetSelector: '[data-tour="accounts-groups"]',
    tab: 'accounts',
    modal: null,
    requiredFeature: 'accounts',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 10: Investments & SIP Overview
  {
    id: 'investments_filters',
    track: 'investments',
    category: 'Investments & Assets',
    title: '5 Asset Classes in One Portfolio',
    description:
      'Filter across All Holdings, Equities/Stocks, Mutual Funds, and Bonds/SGB/PF. Each class tracks FIFO lots, XIRR, and specialized yield metrics.',
    targetSelector: '[data-tour="investments-filters"]',
    tab: 'investments',
    modal: null,
    requiredFeature: 'investments',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'investments_summary',
    track: 'investments',
    category: 'Investments & Assets',
    title: 'Live Valuation, XIRR & Booked Profit',
    description:
      'Track total market value, cost basis, unrealized P&L, realized Booked Profit ledger, and 1-Day Change vs last market session.',
    targetSelector: '[data-tour="investments-summary"]',
    tab: 'investments',
    modal: null,
    requiredFeature: 'investments',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'investments_actions',
    track: 'investments',
    category: 'Investments & Assets',
    title: 'Trade Desk, SIP Scheduler & AMFI NAV Sync',
    description:
      'Log stock trades with automatic SEBI/STT statutory taxes, manage automated Monthly SIPs, or refresh AMFI Mutual Fund NAVs in one tap.',
    targetSelector: '[data-tour="investments-toolbar"]',
    tab: 'investments',
    modal: null,
    requiredFeature: 'investments',
    preferPlacement: 'top',
    padding: 8,
  },

  // Track 11: Analytics, Budgets & More Tools
  {
    id: 'analytics_cashflow',
    track: 'analytics_tools',
    category: 'Analytics & Budgets',
    title: 'Cashflow Summary & A4 PDF Dossiers',
    description:
      'Analyze Week, Month, Year, or Custom timelines, click into Category Treemaps, or export vector-sharp A4 PDF and HTML financial reports.',
    targetSelector: '[data-tour="analytics-cashflow"]',
    tab: 'analytics',
    modal: null,
    requiredFeature: 'analytics',
    preferPlacement: 'bottom',
    padding: 8,
  },
  {
    id: 'more_tools_menu',
    track: 'analytics_tools',
    category: 'Extended Tools & Vault',
    title: 'More Tools Menu (⋮)',
    description:
      'Tap the top-right More button anytime to reach Monthly Budgets, Spend Calendar, Loans & EMIs, Individual Debts, Net Worth, AES-256 Backups, Recycle Bin, and Settings.',
    targetSelector: '[data-tour="header-more-tools"]',
    tab: 'home',
    modal: null,
    preferPlacement: 'bottom',
    padding: 8,
  },
];

export const LIVE_TOUR_TRACKS: LiveTourTrackMeta[] = [
  {
    id: 'add_expense',
    title: 'How to Add an Expense',
    subtitle: 'Interactive 5-step live walkthrough from "+" button to Save Transaction',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'add_expense').length,
    badge: 'Popular',
    group: 'workflow',
  },
  {
    id: 'split_expenses',
    title: 'Split Expense & Groups',
    subtitle: 'Create groups, link friends, split by Equal/Exact/%/Shares & share Secret Links',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'split_expenses').length,
    badge: '5 steps',
    group: 'workflow',
  },
  {
    id: 'add_investment',
    title: 'Adding Investments & Trades',
    subtitle: 'Trade Desk walkthrough: Buy/Sell Stocks & MFs, Demat sync & Contract Note taxes',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'add_investment').length,
    badge: '5 steps',
    group: 'workflow',
  },
  {
    id: 'profile_hub',
    title: 'Profile Hub & Google Sync',
    subtitle: 'Avatar photo cropper, Google Sign-In cloud backup identity & quick theme switch',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'profile_hub').length,
    badge: '4 steps',
    group: 'workflow',
  },
  {
    id: 'csv_import',
    title: 'CSV Import (Passbook & Stocks)',
    subtitle: 'Passbook CSV schema & duplicate check plus Stocks/MF broker CSV importer',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'csv_import').length,
    badge: '4 steps',
    group: 'workflow',
  },
  {
    id: 'settings_hub',
    title: 'Settings & Vault Hub',
    subtitle: 'Profile, Customization accordion, PIN/Bio App Lock, Bank setup & AES-256 backups',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'settings_hub').length,
    badge: '4 steps',
    group: 'workflow',
  },
  {
    id: 'customizations',
    title: 'Customisations & Themes',
    subtitle: 'AMOLED/Light/Dark themes, 4-slot bottom tab presets, widget order & defaults',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'customizations').length,
    badge: '4 steps',
    group: 'workflow',
  },
  {
    id: 'cockpit',
    title: 'Home Cockpit & Search',
    subtitle: 'Net Liquid Wealth, ⌘K Universal Search, and customizable bottom tabs',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'cockpit').length,
    badge: '3 steps',
    group: 'module',
  },
  {
    id: 'accounts',
    title: 'Bank Accounts & Cards',
    subtitle: 'Passbook ledgers, 30% Credit Card guard, and balance reconciliation',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'accounts').length,
    badge: '2 steps',
    group: 'module',
  },
  {
    id: 'investments',
    title: 'Portfolio Overview & SIPs',
    subtitle: 'Asset filters, live valuation, XIRR, Booked Profit & AMFI NAV sync toolbar',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'investments').length,
    badge: '3 steps',
    group: 'module',
  },
  {
    id: 'analytics_tools',
    title: 'Analytics, Budgets & More Tools',
    subtitle: 'Cashflow dossiers, Spend Calendar, Monthly Budgets, Loans & Backups',
    stepCount: ALL_LIVE_TOUR_STEPS.filter((s) => s.track === 'analytics_tools').length,
    badge: '2 steps',
    group: 'module',
  },
];

export interface LiveTourChapter {
  trackId: Exclude<LiveTourTrackId, 'full'>;
  title: string;
  startIndex: number;
  endIndex: number;
  stepCount: number;
}

export const FULL_TOUR_CHAPTERS: LiveTourChapter[] = LIVE_TOUR_TRACKS.map((track) => {
  const startIndex = ALL_LIVE_TOUR_STEPS.findIndex((s) => s.track === track.id);
  let endIndex = startIndex;
  for (let i = ALL_LIVE_TOUR_STEPS.length - 1; i >= 0; i--) {
    if (ALL_LIVE_TOUR_STEPS[i].track === track.id) {
      endIndex = i;
      break;
    }
  }
  return {
    trackId: track.id as Exclude<LiveTourTrackId, 'full'>,
    title: track.title,
    startIndex: Math.max(0, startIndex),
    endIndex: Math.max(0, endIndex),
    stepCount: track.stepCount,
  };
});

export function getStepsForTrack(trackId: LiveTourTrackId): LiveTourStep[] {
  if (trackId === 'full') return ALL_LIVE_TOUR_STEPS;
  return ALL_LIVE_TOUR_STEPS.filter((step) => step.track === trackId);
}
