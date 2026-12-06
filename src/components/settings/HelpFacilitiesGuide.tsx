import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bell,
  BookOpen,
  Calculator,
  Calendar as CalendarIcon,
  CalendarClock,
  Check,
  ChevronDown,
  Coins,
  Compass,
  CreditCard,
  Database,
  FileSpreadsheet,
  History,
  Landmark,
  LayoutDashboard,
  Lightbulb,
  PieChart,
  Receipt,
  RotateCcw,
  Scale,
  Search,
  ShieldCheck,
  Sliders,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { ActiveTab } from '../../types';
import { SettingsSectionId } from './SettingsModal';
import { GraphicalAppTour } from './GraphicalAppTour';

interface HelpFacilitiesGuideProps {
  onClose: () => void;
  onNavigateTab: (tab: ActiveTab) => void;
  onOpenBackup: () => void;
  onOpenRecurring: () => void;
  onOpenSection: (section: SettingsSectionId) => void;
  onOpenNetWorth?: () => void;
  onOpenLoans?: () => void;
  onOpenDebts?: () => void;
  onOpenSplitExpenses?: () => void;
  onOpenAnalysisExport?: () => void;
  onOpenBudget?: () => void;
  onOpenCalendar?: () => void;
  onOpenNotifications?: () => void;
  onOpenBulkActions?: () => void;
  onOpenAllTransactions?: () => void;
  onOpenCategories?: () => void;
}

interface FacilityEntry {
  id: string;
  moduleNumber: string;
  category: string;
  title: string;
  tagline: string;
  icon: React.ComponentType<{ className?: string }>;
  colorClass: string;
  actionLabel?: string;
  onAction?: () => void;
  overview: string;
  steps: string[];
  features: string[];
  proTip: string;
}

export const HelpFacilitiesGuide: React.FC<HelpFacilitiesGuideProps> = ({
  onNavigateTab,
  onOpenBackup,
  onOpenRecurring,
  onOpenSection,
  onOpenNetWorth,
  onOpenLoans,
  onOpenDebts,
  onOpenSplitExpenses,
  onOpenAnalysisExport,
  onOpenBudget,
  onOpenCalendar,
  onOpenNotifications,
  onOpenBulkActions,
  onOpenAllTransactions,
  onOpenCategories,
}) => {
  const [activeView, setActiveView] = useState<'tour' | 'reference'>('tour');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFacilityId, setSelectedFacilityId] = useState<string | null>('dashboard_liquid_wealth');
  const [activeCategoryFilter, setActiveCategoryFilter] = useState('All');

  const facilities: FacilityEntry[] = useMemo(
    () => [
      {
        id: 'dashboard_liquid_wealth',
        moduleNumber: '01',
        category: 'Banking & Cash',
        title: 'Net Liquid Wealth & Cockpit',
        tagline: 'Spendable cash tracking, MTD/YTD velocity, and customizable home widgets',
        icon: LayoutDashboard,
        colorClass: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20',
        actionLabel: 'Go to Home Cockpit',
        onAction: () => onNavigateTab('home'),
        overview:
          'The Home Cockpit tracks your true spendable liquidity first. It separates Net Liquid Wealth (bank balances, cash, and demat cash minus credit card dues) from locked investments and liabilities.',
        steps: [
          'Check the Net Liquid Wealth card at the top to see immediately spendable funds.',
          'Review Month-to-Date (MTD) and Year-to-Date (YTD) spending and savings velocity.',
          'Tap any widget shortcut to jump directly into Passbooks, Trades, Budgets, or Debts.',
          'Adjust widget order or visibility anytime from Settings → Customize.',
        ],
        features: [
          'Formula: Net Liquid Wealth = (Bank Balances + Cash + Demat Cash) − Credit Card Outstanding',
          'Includes Liquid Cash Inclusion toggle in Settings for fixed deposits or reserved accounts',
          'Day-wise spending curve and top category spending insights',
          'Full Customizer controls widget ordering across Home, Analytics, and Investments',
        ],
        proTip:
          'Keep Net Liquid Wealth positive—never treat unused credit card limits as spendable cash.',
      },
      {
        id: 'transactions_entry',
        moduleNumber: '02',
        category: 'Banking & Cash',
        title: 'Transactions, Passbooks & Universal Search (⌘K)',
        tagline: 'Log expenses, income, or self-transfers and filter all entries instantaneously',
        icon: Receipt,
        colorClass: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20',
        actionLabel: 'Open All Transactions',
        onAction: () => (onOpenAllTransactions ? onOpenAllTransactions() : onNavigateTab('accounts')),
        overview:
          'Log daily expenses, salary/income credits, and inter-account transfers. Launch from a specific passbook to pre-select its account automatically, or open All Transactions / ⌘K to search across every ledger.',
        steps: [
          'Tap the global "+" button or "+ Add Transaction" inside any bank or wallet passbook.',
          'Choose Expense, Income, or Transfer (self-transfers move funds without inflating spend).',
          'Enter amount in Indian Rupees (₹), pick category, date/time (DD/MM/YYYY), and notes or tags.',
          'Press ⌘K / Ctrl+K (or Search in the header) to jump to any entry, account, holding, or tool.',
        ],
        features: [
          'Indian numbering notation (₹ Lakhs and Crores) with exact paise precision',
          'Quick amount chips (+₹100, +₹500, +₹1,000, +₹2,000, +₹5,000) for rapid entry',
          'All Transactions view with date-range, type, category, tag, and account filters',
          'Instant running balance updates across source and destination accounts',
        ],
        proTip:
          'Always log moving money between your own bank accounts or wallets as a "Transfer" so monthly expense analytics stay accurate.',
      },
      {
        id: 'bank_settings_accounts',
        moduleNumber: '03',
        category: 'Banking & Cash',
        title: 'Bank Accounts, Sequence Order & Balance Reconcile',
        tagline: 'Manage banks, cash wallets, demat cash, custom logos, and statement audits',
        icon: Landmark,
        colorClass: 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/20',
        actionLabel: 'Open Bank Settings',
        onAction: () => onOpenSection('bank_accounts'),
        overview:
          'Add savings accounts, wallets, and demat cash ledgers with custom bank colors and cropped icons. Reorder account cards, reconcile passbook mismatches, archive old accounts, or recover deleted accounts.',
        steps: [
          'Open the Accounts tab or Settings → Bank & Credit Card Management.',
          'Add an account with opening balance, type, color accent, and optional custom logo image.',
          'Use Reorder Account Sequence to control how accounts appear across tabs and pickers.',
          'Inside any passbook, tap Reconcile Balance to log an adjustment if interest or bank fees differ.',
        ],
        features: [
          'Line-by-line running balance audit inside every passbook',
          'Built-in Image Cropper for custom bank or card brand icons',
          'Archive inactive accounts cleanly without losing historical transaction trails',
          'Passbook CSV export and printable A4 PDF statement generation',
        ],
        proTip:
          'Run Reconcile Balance monthly against your bank statement to catch unlogged SMS alerts, interest credits, or ATM charges.',
      },
      {
        id: 'credit_cards',
        moduleNumber: '04',
        category: 'Banking & Cash',
        title: 'Credit Cards, 30% Limit Guard & Bill Settlements',
        tagline: 'Monitor credit utilization ratios, statement cycles, and card bill transfers',
        icon: CreditCard,
        colorClass: 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20',
        actionLabel: 'View Accounts & Cards',
        onAction: () => onNavigateTab('accounts'),
        overview:
          'Track credit card spending as a liability rather than spendable cash. FinSync calculates real-time credit utilization against your total limit and warns when utilization crosses 30%.',
        steps: [
          'Create a Credit Card account and enter your Total Credit Limit.',
          'Select the card as payment source whenever you spend on credit.',
          'Watch the live utilization gauge on the card summary (Green ≤30%, Amber 30–70%, Rose >70%).',
          'Tap Pay Bill to record a transfer from your bank account when paying the card statement.',
        ],
        features: [
          'Color-coded credit utilization indicator with explicit percentage labels',
          'Automatic deduction of outstanding card dues from Net Liquid Wealth',
          'Supports partial or full card statement payments via transfer entries',
          'Billing cycle and due-date awareness alongside Reminders & Alerts',
        ],
        proTip:
          'Paying down credit card dues before statement generation keeps utilization under 30% and improves credit health.',
      },
      {
        id: 'net_worth_loans',
        moduleNumber: '05',
        category: 'Wealth & Liabilities',
        title: 'Net Worth Balance Sheet',
        tagline: 'Unified view of liquid cash, investments, receivables, and loan liabilities',
        icon: Scale,
        colorClass: 'bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 border-cyan-500/20',
        actionLabel: 'Open Net Worth Sheet',
        onAction: () => (onOpenNetWorth ? onOpenNetWorth() : onNavigateTab('home')),
        overview:
          'Combines every asset and liability across FinSync into an executive personal balance sheet—showing total assets, total liabilities, debt-to-asset ratio, and printable Net Worth dossiers.',
        steps: [
          'Open Net Worth from More Tools or the Dashboard Net Worth widget.',
          'Inspect Liquid Cash, Portfolio Market Value, Money Lent, and Active Loans side-by-side.',
          'Customize visible Net Worth cards via Settings → Customize → Net Worth.',
          'Export a formatted A4 PDF Net Worth Balance Sheet for personal archives or advisors.',
        ],
        features: [
          'Formula: Net Worth = Net Liquid Wealth + Investments + Money Lent − Loans − Borrowed Debts',
          'Category breakdown across Cash, Equities, Mutual Funds, SGBs, Bonds/PF, and Liabilities',
          'Real-time updates whenever transactions, trades, or loan payments change',
          'Dedicated PDF Balance Sheet Dossier generator',
        ],
        proTip:
          'Review Net Worth quarterly alongside Investment XIRR to measure true wealth compounding after debt.',
      },
      {
        id: 'loans_emi',
        moduleNumber: '06',
        category: 'Wealth & Liabilities',
        title: 'Loans, EMI Schedules & Prepayments',
        tagline: 'Track home, auto, or personal loans with principal-interest amortization',
        icon: Calculator,
        colorClass: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border-indigo-500/20',
        actionLabel: 'Open Loans & EMIs',
        onAction: () => (onOpenLoans ? onOpenLoans() : onNavigateTab('home')),
        overview:
          'Track term loans with exact reducing-balance EMI math. See how each monthly EMI splits between principal repayment and interest cost, and simulate or log prepayments.',
        steps: [
          'Open Loans from More Tools and tap Add Loan.',
          'Enter sanctioned principal, annual interest rate (%), tenure in months, and start date.',
          'View the full amortization schedule showing remaining principal after every installment.',
          'Log regular EMI payments or extra prepayments to reduce outstanding loan liability.',
        ],
        features: [
          'Reducing-balance EMI amortization engine with principal vs interest breakdown',
          'Automatically reduces Consolidated Net Worth by remaining loan principal',
          'Links EMI schedules with Reminders & Alerts for upcoming due dates',
          'Supports extra principal prepayments and tenure/interest recalculation',
        ],
        proTip:
          'Even one extra EMI-sized prepayment per year significantly cuts total interest paid on long-tenure home loans.',
      },
      {
        id: 'investments_portfolio',
        moduleNumber: '07',
        category: 'Investments & Automation',
        title: 'Multi-Asset Portfolio, AMFI NAVs & Statutory Charges',
        tagline: 'Stocks, Mutual Funds, SGB Gold, Bonds/FD, and EPF/PPF with FIFO & XIRR',
        icon: TrendingUp,
        colorClass: 'bg-violet-500/10 text-violet-700 dark:text-violet-400 border-violet-500/20',
        actionLabel: 'Open Investments Tab',
        onAction: () => onNavigateTab('investments'),
        overview:
          'Track equities, mutual funds, Sovereign Gold Bonds, fixed-income bonds/FDs, and PF/PPF holdings in one portfolio. Records FIFO lots, calculates XIRR/CAGR, and itemizes Indian exchange statutory taxes.',
        steps: [
          'Open the Investments tab to inspect portfolio value, invested capital, and day change.',
          'Tap Log Trade to buy or sell Stocks (NSE/BSE) or Mutual Funds (with AMFI scheme lookup).',
          'Review automatically computed STT, Stamp Duty, SEBI turnover fees, and GST per order.',
          'Use Refresh NAVs to pull latest AMFI mutual fund prices or bulk-import via Investment CSV.',
        ],
        features: [
          'FIFO lot matching for realized and unrealized capital gains accuracy',
          'AMFI Mutual Fund scheme lookup & automated NAV synchronization',
          'Indian statutory charges engine (STT, Stamp Duty, Exchange & SEBI charges, GST)',
          'Portfolio charts: Valuation Trajectory, Asset Allocation, Stocks vs MF, and Growth Bars',
        ],
        proTip:
          'Use exact AMFI scheme codes when adding mutual funds so NAV refreshes keep your XIRR accurate.',
      },
      {
        id: 'sip_recurring_engine',
        moduleNumber: '08',
        category: 'Investments & Automation',
        title: 'SIP & Recurring Automation Engine',
        tagline: 'Automate monthly Mutual Fund SIPs, bills, rent, salary credits, and transfers',
        icon: CalendarClock,
        colorClass: 'bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/20',
        actionLabel: 'Open Recurring & SIPs',
        onAction: onOpenRecurring,
        overview:
          'Schedule recurring transactions and mutual fund SIP investments once and let FinSync execute or prompt them on schedule with weekend/holiday handling.',
        steps: [
          'Open Recurring Automation or SIP Manager from More Tools or Investments.',
          'Create a schedule specifying frequency (Monthly, Quarterly, Yearly), due day, and account.',
          'Enable Auto-Process so due entries post cleanly into your passbook or holdings.',
          'Check execution logs, pause, edit, or skip upcoming cycles anytime.',
        ],
        features: [
          'Unified scheduler for bank bills, salaries, transfers, and MF SIP installments',
          'Execution history log to prevent duplicate postings on the same cycle',
          'Countdown badges and Reminders & Alerts integration for upcoming debits',
          'Holiday/weekend awareness for banking schedules',
        ],
        proTip:
          'Schedule SIPs 2–3 days after salary credit so automated debits always align with available bank cash.',
      },
      {
        id: 'debts_group_split',
        moduleNumber: '09',
        category: 'Debts & Split Groups',
        title: 'Split Expenses, Secret Link Joining & Cloud Lifecycle',
        tagline: 'Group bills, constant Secret Links/Codes, Passbook sync, and Soft/Hard Delete',
        icon: Users,
        colorClass: 'bg-teal-500/10 text-teal-700 dark:text-teal-400 border-teal-500/20',
        actionLabel: 'Open Split Expenses',
        onAction: () => (onOpenSplitExpenses ? onOpenSplitExpenses() : onNavigateTab('split_expenses')),
        overview:
          'Split trips, household bills, and shared expenses online or offline. Every group has one constant Secret Link and 8-character Joining Code that any member can share, with smart slot matching and two-way Passbook & Debt sync.',
        steps: [
          'Create a group with friends (active FinSync users or offline pending slots) and log bills with Equal, Exact, Percentage, Shares, or Multi-Payer splits.',
          'Tap Share Invite to send the constant Secret Link or 8-character Joining Code—any member can share it anytime.',
          'When a friend joins, exact Google display name matches auto-select their pending slot; otherwise they pick their slot or join as a new member without creating duplicates.',
          'Settle balances via Settle Up (protected from accidental standalone Passbook deletion). Once settled, any member can Cloud Soft-Delete the group (recoverable from the Deleted tab) or permanently Hard-Delete it locally.',
        ],
        features: [
          'One constant Secret Link and 8-character Joining Code per group with offline-resilient Firestore sync',
          'Smart duplicate-member prevention: auto-matches unique names or lets joiners claim a pending slot',
          'Automatic personal Passbook Expense (my share) + Debt Transfer sync and friend-contact creation',
          'Deleted tab supports Restore & Re-upload to cloud, Archive/Hide Locally when unsettled, or Permanent Hard Delete purging linked Passbook & Debt entries',
        ],
        proTip:
          'Always settle up balances before deleting a shared group from the cloud; unsettled groups can still be archived locally anytime.',
      },
      {
        id: 'individual_debts',
        moduleNumber: '10',
        category: 'Debts & Split Groups',
        title: 'Individual Debts & Receivables Ledger',
        tagline: 'Track personal money lent and borrowed with contact-wise settlement ledgers',
        icon: Coins,
        colorClass: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20',
        actionLabel: 'Open Debts Ledger',
        onAction: () => (onOpenDebts ? onOpenDebts() : onNavigateTab('debts')),
        overview:
          'Track one-to-one money lent (receivables) and money borrowed (payables) by contact. Both standalone loans and linked Split Group shares appear in each person’s unified ledger.',
        steps: [
          'Open Debts from the navigation bar or More Tools.',
          'Add a contact and record Lent or Borrowed entries tied to your bank or cash account.',
          'Record partial or full repayments anytime using Settle / Record Repayment.',
          'Send clean balance reminders via WhatsApp/SMS or export a contact PDF ledger.',
        ],
        features: [
          'System "Debt Loan" account tracks lending and borrowing without distorting real expenses',
          'Live summary showing Net Receivable, Net Payable, and settled contacts',
          'One-tap WhatsApp / SMS balance reminder composer',
          'Per-contact Debt Ledger PDF report generation',
        ],
        proTip:
          'Use the phone number field when creating a Debt contact so WhatsApp/SMS settlement reminders open the right chat immediately.',
      },
      {
        id: 'budgeting_limits',
        moduleNumber: '11',
        category: 'Analytics, Budgets & Reports',
        title: 'Analytics, Spend Calendar, Monthly Budgets & Alerts',
        tagline: 'Cashflow trends, category treemaps, daily calendar grid, budget caps, and reminders',
        icon: PieChart,
        colorClass: 'bg-pink-500/10 text-pink-700 dark:text-pink-400 border-pink-500/20',
        actionLabel: 'Open Monthly Budgets',
        onAction: () => (onOpenBudget ? onOpenBudget() : onNavigateTab('analytics')),
        overview:
          'Combine deep analytics with proactive monthly planning. Track 6-month cashflow curves, inspect daily spending on the Calendar view, enforce Monthly Budget caps, and review due alerts in Reminders.',
        steps: [
          'Visit Analytics for Spend vs Income breakdowns, Category Treemaps, and Day-wise curves.',
          'Open Calendar View to inspect daily green income and rose expense totals by date.',
          'Open Monthly Budget to set overall or per-category caps (or Copy Previous Month in one tap).',
          'Check Reminders & Alerts (bell tool in More Tools) for budget ≥80% warnings and upcoming bills/EMIs.',
        ],
        features: [
          '6-Month Comparative Income vs Expense charts & Day-Wise Spending Curve',
          'Interactive Spend & Income Calendar with 1-tap date transaction drilldowns',
          'Monthly Budget meters: Green (within cap), Amber (≥80% warning), Rose (>100% exceeded)',
          'Centralized Reminders & Alerts feed for due SIPs, recurring bills, and budget warnings',
        ],
        proTip:
          'Check Calendar View weekly—visualizing zero-spend days helps curb impulse discretionary purchases.',
      },
      {
        id: 'csv_pdf_reports',
        moduleNumber: '12',
        category: 'Analytics, Budgets & Reports',
        title: 'CSV Engines, Bulk Import History & PDF Dossiers',
        tagline: 'Import/export Passbook & Investment CSVs, revert bulk imports, and print A4 PDFs',
        icon: FileSpreadsheet,
        colorClass: 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/20',
        actionLabel: 'Open Export Dossier',
        onAction: () => (onOpenAnalysisExport ? onOpenAnalysisExport() : onOpenSection('csv_engine')),
        overview:
          'Migrate data cleanly with duplicate detection, revert any batch import with Bulk Import History, and export vector-sharp A4 PDF dossiers or HTML reports across Passbooks, Debts, Groups, Net Worth, and Analytics.',
        steps: [
          'Open Settings → Passbook CSV Engine or Investment CSV Engine to export or import spreadsheets.',
          'During CSV import, review detected duplicate entries and choose Skip Duplicates or Import All.',
          'Open Bulk Import History in More Tools to inspect past imports or revert an entire batch cleanly.',
          'Tap Print / Export Dossier in Analytics, Passbook, Group Split, or Net Worth for printable A4 PDFs.',
        ],
        features: [
          'Duplicate Entries detector prevents double-importing matching historical transactions',
          'Bulk Import History supports atomic rollback of any completed CSV import batch',
          'Vector A4 PDF Dossiers & HTML Report Viewer with clean print pagination (charts never split across pages)',
          'Compatible with Excel, Google Sheets, and Indian CA / ITR filing workflows',
        ],
        proTip:
          'Export both your Passbook CSV and Annual Analysis PDF Dossier at March 31 for effortless financial-year tax preparation.',
      },
      {
        id: 'app_lock_security',
        moduleNumber: '13',
        category: 'Security, Backup & Recovery',
        title: 'Biometric App Lock, AES-256 Backups & 30-Day Bin',
        tagline: 'Fingerprint/PIN vault, .finsync.enc encrypted files, Google Drive sync & Recycle Bin',
        icon: ShieldCheck,
        colorClass: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20',
        actionLabel: 'Open Backup & Restore',
        onAction: onOpenBackup,
        overview:
          'Keep financial data private and recoverable. Protect app access with native Android Biometrics or App PIN, back up locally or to Google Drive with AES-256-GCM encryption, and recover accidental deletes from the 30-day Recycle Bin.',
        steps: [
          'Open Settings → App Lock & Vault Security to enable Fingerprint/Face Unlock or a Vault PIN.',
          'Open Backup & Restore to export an AES-256-GCM encrypted `.finsync.enc` vault file locally.',
          'Connect Google Drive to enable private app-folder backups and restore eligible Drive backups during onboarding or from Android Settings.',
          'Visit Settings → Recycle Bin anytime within 30 days to restore deleted entries, accounts, holdings, or debts.',
        ],
        features: [
          'Native Android Biometric prompt on launch/resume plus quick Lock button in the top bar',
          'Military-grade AES-256-GCM encryption for `.finsync.enc` backups',
          'Private Google Drive backup sync, Drive-only onboarding restore, and local encrypted-file/custom-password restore in Android Settings',
          '30-Day Recycle Bin retention with Restore and Permanent Delete controls',
        ],
        proTip:
          'Verify Google Drive sync or save a fresh `.finsync.enc` file before switching phones or clearing browser storage.',
      },
      {
        id: 'customization_themes',
        moduleNumber: '14',
        category: 'Customization & Settings',
        title: 'Themes, Customizer, Categories, Feature Lock & Maintenance',
        tagline: 'Light/Dark/OLED Black modes, 4-slot bottom nav, categories, module lock & ledger repair',
        icon: Sliders,
        colorClass: 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/20',
        actionLabel: 'Open Customization',
        onAction: () => onOpenSection('customize'),
        overview:
          'Shape FinSync around your daily habits. Switch between Light, Dark, and Pure Black OLED themes, swap bottom navigation tabs, reorder More Tools, customize categories, lock unused modules, or run ledger balance repairs.',
        steps: [
          'Open Settings → Theme Selection to switch between Light, Dark, and AMOLED Pure Black modes.',
          'Open Full Customizer to change your 4 bottom navigation tabs and toggle/reorder dashboard cards.',
          'Open Category Manager to add custom expense or income categories with icons and colors.',
          'Use Feature Lock to hide modules you do not use, or Maintenance to recalculate all running balances.',
        ],
        features: [
          'Three visual themes: crisp Light, Slate Dark, and Pure Black (#000000) OLED mode',
          'Customizable 4-slot Bottom Navigation Bar and reorderable Extended Tools drawer',
          'Category Manager for custom icons, color badges, and category-level budgeting',
          'Audit & Ledger Maintenance: recalculate balances or use Reset to Zero to erase app-private Android data, discard unsynchronized changes, close the app, and relaunch into setup',
        ],
        proTip:
          'Put your most-used workflow—whether Investments, Split Expenses, or Debts—into the 4-slot bottom bar for instant thumb access.',
      },
    ],
    [
      onNavigateTab,
      onOpenAllTransactions,
      onOpenAnalysisExport,
      onOpenBackup,
      onOpenBudget,
      onOpenDebts,
      onOpenLoans,
      onOpenNetWorth,
      onOpenRecurring,
      onOpenSection,
      onOpenSplitExpenses,
    ]
  );

  const categories = [
    'All',
    'Banking & Cash',
    'Wealth & Liabilities',
    'Investments & Automation',
    'Debts & Split Groups',
    'Analytics, Budgets & Reports',
    'Security, Backup & Recovery',
    'Customization & Settings',
  ];

  const filteredFacilities = facilities.filter((fac) => {
    const matchesCategory = activeCategoryFilter === 'All' || fac.category === activeCategoryFilter;
    if (!searchQuery.trim()) return matchesCategory;

    const q = searchQuery.toLowerCase().trim();
    return (
      matchesCategory &&
      (fac.title.toLowerCase().includes(q) ||
        fac.tagline.toLowerCase().includes(q) ||
        fac.overview.toLowerCase().includes(q) ||
        fac.steps.some((s) => s.toLowerCase().includes(q)) ||
        fac.features.some((f) => f.toLowerCase().includes(q)))
    );
  });

  const handleOpenReferenceFromTour = (facilityId: string) => {
    setActiveCategoryFilter('All');
    setSearchQuery('');
    setSelectedFacilityId(facilityId);
    setActiveView('reference');
  };

  return (
    <div className="space-y-6 pb-20 font-sans text-slate-900 dark:text-white">
      {/* Header & View Switcher */}
      <div className="p-5 sm:p-6 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-slate-900 dark:bg-emerald-600 text-white flex items-center justify-center shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              FinSync Ji Guide & Live App Tour
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Live interactive spotlight walkthroughs across real UI screens and full 14-module guide
            </p>
          </div>
        </div>

        {/* Segmented Control */}
        <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800 shrink-0 self-start md:self-auto">
          <button
            type="button"
            onClick={() => setActiveView('tour')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeView === 'tour'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Compass className="w-3.5 h-3.5 shrink-0" />
            <span>Live App Tour</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveView('reference')}
            className={`min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              activeView === 'reference'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>All Features (14)</span>
          </button>
        </div>
      </div>

      {/* View 1: Interactive Graphical App Tour + Quick Launch Strip */}
      {activeView === 'tour' && (
        <div className="space-y-5">
          <GraphicalAppTour
            callbacks={{
              onOpenHome: () => onNavigateTab('home'),
              onOpenAccounts: () => onNavigateTab('accounts'),
              onOpenInvestments: () => onNavigateTab('investments'),
              onOpenSplitExpenses: () =>
                onOpenSplitExpenses ? onOpenSplitExpenses() : onNavigateTab('split_expenses'),
              onOpenAnalytics: () => onNavigateTab('analytics'),
              onOpenNetWorth: () => (onOpenNetWorth ? onOpenNetWorth() : onNavigateTab('home')),
              onOpenSecurity: () => onOpenSection('security'),
              onOpenReferenceItem: handleOpenReferenceFromTour,
            }}
          />

          {/* Quick Jump Strip to Common Tools */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">Quick Shortcuts Across Modules</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Launch secondary tools directly from the guide
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveView('reference')}
                className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Browse All 14 Modules →
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {[
                {
                  label: 'Monthly Budget',
                  icon: PieChart,
                  action: () => (onOpenBudget ? onOpenBudget() : onNavigateTab('analytics')),
                },
                {
                  label: 'Spend Calendar',
                  icon: CalendarIcon,
                  action: () => (onOpenCalendar ? onOpenCalendar() : onNavigateTab('analytics')),
                },
                {
                  label: 'Loans & EMIs',
                  icon: Calculator,
                  action: () => (onOpenLoans ? onOpenLoans() : onNavigateTab('home')),
                },
                {
                  label: 'Reminders',
                  icon: Bell,
                  action: () => (onOpenNotifications ? onOpenNotifications() : onNavigateTab('home')),
                },
                {
                  label: 'Bulk Imports',
                  icon: History,
                  action: () => (onOpenBulkActions ? onOpenBulkActions() : onOpenSection('csv_engine')),
                },
                {
                  label: 'Categories',
                  icon: Sliders,
                  action: () => (onOpenCategories ? onOpenCategories() : onOpenSection('customize')),
                },
              ].map((shortcut) => {
                const SIcon = shortcut.icon;
                return (
                  <button
                    key={shortcut.label}
                    type="button"
                    onClick={shortcut.action}
                    className="min-h-[48px] px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100 dark:hover:bg-slate-800 text-left flex items-center gap-2.5 cursor-pointer transition-colors"
                  >
                    <SIcon className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                      {shortcut.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* View 2: Complete Searchable 14-Module Feature Reference */}
      {activeView === 'reference' && (
        <div className="space-y-4">
          {/* Search & Category Filter */}
          <div className="space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search features (e.g. Secret Link, Hard Delete, SIP, AMFI, Biometrics, Budget, Loans, CSV)..."
                className="w-full min-h-[44px] pl-10 pr-10 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveCategoryFilter(cat)}
                  className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    activeCategoryFilter === cat
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 font-bold'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {filteredFacilities.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-2">
              <p className="text-sm font-bold text-slate-900 dark:text-white">No matching feature guides found</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Try clearing your search or switching category filter back to All.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActiveCategoryFilter('All');
                }}
                className="mt-2 min-h-[40px] px-4 py-2 rounded-xl bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-bold cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredFacilities.map((fac) => {
                const isExpanded = selectedFacilityId === fac.id;
                const Icon = fac.icon;

                return (
                  <div
                    key={fac.id}
                    className={`rounded-2xl transition-colors border ${
                      isExpanded
                        ? 'bg-white dark:bg-slate-900 border-emerald-500/50 shadow-sm'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedFacilityId(isExpanded ? null : fac.id)}
                      className="w-full p-4 sm:p-5 flex items-center justify-between gap-3 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 border ${fac.colorClass}`}>
                          <Icon className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5 tabular-nums">
                            <span>Module {fac.moduleNumber}</span>
                            <span aria-hidden="true">·</span>
                            <span>{fac.category}</span>
                          </div>
                          <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate mt-0.5">
                            {fac.title}
                          </h4>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            {fac.tagline}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 hidden sm:inline">
                          {isExpanded ? 'Hide' : 'Read Guide'}
                        </span>
                        <div
                          className={`w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 transition-transform duration-150 ${
                            isExpanded ? 'rotate-180 bg-slate-100 dark:bg-slate-800 text-emerald-600 dark:text-emerald-400' : ''
                          }`}
                        >
                          <ChevronDown className="w-4 h-4" />
                        </div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="px-4 pb-5 sm:px-6 sm:pb-6 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-5">
                        {/* Overview + Direct Launch */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                            {fac.overview}
                          </p>
                          {fac.actionLabel && fac.onAction && (
                            <button
                              type="button"
                              onClick={fac.onAction}
                              className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
                            >
                              <span>{fac.actionLabel}</span>
                              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                            </button>
                          )}
                        </div>

                        {/* Two-Column Breakdown separated by hairline divider/surface contrast */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 space-y-3">
                            <h5 className="text-xs font-bold text-slate-900 dark:text-white">
                              How to Use (Step-by-Step)
                            </h5>
                            <div className="space-y-2.5">
                              {fac.steps.map((step, idx) => (
                                <div key={idx} className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                                  <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                                    {idx + 1}.
                                  </span>
                                  <span>{step}</span>
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 space-y-3">
                            <h5 className="text-xs font-bold text-slate-900 dark:text-white">
                              Key Capabilities & Rules
                            </h5>
                            <div className="space-y-2.5">
                              {fac.features.map((feat, idx) => (
                                <div key={idx} className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                                  <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                  <span>{feat}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Best Practice Tip */}
                        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-3">
                          <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <div className="font-bold text-amber-800 dark:text-amber-300 mb-0.5">
                              Financial Best Practice
                            </div>
                            <p className="leading-relaxed">{fac.proTip}</p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
