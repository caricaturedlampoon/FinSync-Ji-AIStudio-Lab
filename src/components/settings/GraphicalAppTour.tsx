import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  Calculator,
  CalendarDays,
  Check,
  Cloud,
  Compass,
  CreditCard,
  Database,
  FileSpreadsheet,
  Fingerprint,
  Landmark,
  LayoutDashboard,
  Link2,
  Palette,
  PieChart,
  Play,
  Plus,
  Receipt,
  RotateCcw,
  Scale,
  Search,
  Settings,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  TrendingUp,
  UserCircle2,
  Users,
  Zap,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  ALL_LIVE_TOUR_STEPS,
  LIVE_TOUR_TRACKS,
  LiveTourTrackId,
} from '../../config/liveTourSteps';

export interface TourActionCallbacks {
  onOpenHome: () => void;
  onOpenAccounts: () => void;
  onOpenInvestments: () => void;
  onOpenSplitExpenses: () => void;
  onOpenAnalytics: () => void;
  onOpenNetWorth: () => void;
  onOpenSecurity: () => void;
  onOpenReferenceItem: (facilityId: string) => void;
}

interface Hotspot {
  id: string;
  label: string;
  title: string;
  detail: string;
}

interface TourStop {
  id: string;
  stepNumber: string;
  shortLabel: string;
  title: string;
  category: string;
  summary: string;
  facilityId: string;
  liveTrackId: LiveTourTrackId;
  actionLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  accentText: string;
  accentBg: string;
  hotspots: Hotspot[];
}

const TRACK_ICON_MAP: Record<Exclude<LiveTourTrackId, 'full'>, React.ComponentType<{ className?: string }>> = {
  add_expense: Receipt,
  split_expenses: Users,
  add_investment: Zap,
  profile_hub: UserCircle2,
  csv_import: FileSpreadsheet,
  settings_hub: Settings,
  customizations: Palette,
  cockpit: LayoutDashboard,
  accounts: Landmark,
  investments: TrendingUp,
  analytics_tools: PieChart,
};

const TOUR_STOPS: TourStop[] = [
  {
    id: 'add_expense',
    stepNumber: '01',
    shortLabel: 'Add Expense',
    title: 'How to Log an Expense in 5 Steps',
    category: 'Live Guided Flow',
    summary:
      'Tap the centered "+" button, keep Expense selected, enter your ₹ amount or tap quick chips, pick your Bank/Card & Category, and tap Save Transaction.',
    facilityId: 'transactions_entry',
    liveTrackId: 'add_expense',
    actionLabel: 'Show Live on UI',
    icon: Plus,
    accentText: 'text-emerald-700 dark:text-emerald-300',
    accentBg: 'bg-emerald-600',
    hotspots: [
      {
        id: 'fab',
        label: '1. "+" Button',
        title: 'Centered Bottom Action Button',
        detail:
          'Available on every main screen; opens the full Transaction Recorder for Expenses, Income, or Self-Transfers.',
      },
      {
        id: 'type_amt',
        label: '2. Type & Amount',
        title: 'Expense / Income / Transfer + Quick Chips',
        detail:
          'Pick Expense or Transfer (self-transfers never inflate spend), then type in ₹ or tap +100..+5k helper chips.',
      },
      {
        id: 'acc_save',
        label: '3. Account & Save',
        title: 'Instant Passbook & Budget Update',
        detail:
          'Choose payment source & category, then Save Transaction to update running balances and monthly budgets live.',
      },
    ],
  },
  {
    id: 'cockpit',
    stepNumber: '02',
    shortLabel: 'Cockpit',
    title: 'Cockpit, Liquid Wealth & Search',
    category: 'Home Overview',
    summary:
      'See real spendable money first. FinSync separates liquid bank, cash, and demat balances (minus credit card dues) from locked long-term investments.',
    facilityId: 'dashboard_liquid_wealth',
    liveTrackId: 'cockpit',
    actionLabel: 'Show Live on Home',
    icon: LayoutDashboard,
    accentText: 'text-emerald-700 dark:text-emerald-300',
    accentBg: 'bg-emerald-600',
    hotspots: [
      {
        id: 'formula',
        label: 'Liquid Cash Formula',
        title: 'Spendable Cash After Card Dues',
        detail:
          'Net Liquid Wealth = (Bank + Cash + Demat Cash) − Credit Card Outstanding, so card bills never inflate your usable cash.',
      },
      {
        id: 'velocity',
        label: 'MTD / YTD Velocity',
        title: 'Month-to-Date & Year-to-Date Flow',
        detail:
          'Compare income, expenses, and net surplus across the current month and financial year in real time.',
      },
      {
        id: 'widgets',
        label: '⌘K Search & Tabs',
        title: 'Universal Search & 4-Slot Bottom Bar',
        detail:
          'Jump to any entry or tool with ⌘K Search and swap your 4 bottom navigation slots anytime in Settings → Customize.',
      },
    ],
  },
  {
    id: 'passbook',
    stepNumber: '03',
    shortLabel: 'Passbooks',
    title: 'Passbooks, Cards & Reconciliation',
    category: 'Banking & Ledgers',
    summary:
      'Inspect line-by-line running balances for every bank, wallet, and credit card, keep card utilization under 30%, and reconcile monthly statements.',
    facilityId: 'bank_settings_accounts',
    liveTrackId: 'accounts',
    actionLabel: 'Show Live on Accounts',
    icon: Landmark,
    accentText: 'text-blue-700 dark:text-blue-300',
    accentBg: 'bg-blue-600',
    hotspots: [
      {
        id: 'running',
        label: 'Running Balance',
        title: 'Line-by-Line Passbook Audit',
        detail:
          'Every debit, credit, and transfer updates the exact running balance; use Reconcile Balance if bank interest or fees differ.',
      },
      {
        id: 'utilization',
        label: 'Card Utilization',
        title: '30% Credit Limit Guard',
        detail:
          'Tracks unbilled card spend vs limit (Green ≤30%, Amber 30–70%, Rose >70%) and logs Pay Bill transfers cleanly.',
      },
      {
        id: 'search',
        label: '⌘K Search',
        title: 'Instant Command & Entry Finder',
        detail:
          'Press ⌘K / Ctrl+K or tap Search in the top bar to filter transactions, accounts, holdings, or quick actions.',
      },
    ],
  },
  {
    id: 'investments',
    stepNumber: '04',
    shortLabel: 'Investments',
    title: 'Multi-Asset Portfolio, SIPs & Charges',
    category: 'Wealth Growth',
    summary:
      'Manage Stocks, Mutual Funds (AMFI NAV sync), Sovereign Gold Bonds (SGB), Bonds/FDs, and EPF/PPF with FIFO tracking and SEBI statutory taxes.',
    facilityId: 'investments_portfolio',
    liveTrackId: 'investments',
    actionLabel: 'Show Live on Portfolio',
    icon: TrendingUp,
    accentText: 'text-violet-700 dark:text-violet-300',
    accentBg: 'bg-violet-600',
    hotspots: [
      {
        id: 'allocation',
        label: 'Asset Mix',
        title: '5 Asset Classes in One Ledger',
        detail:
          'Track Stocks, Equity/Debt Mutual Funds, SGB tranches, Fixed Deposits/Bonds, and PF/PPF with live XIRR and CAGR.',
      },
      {
        id: 'charges',
        label: 'Statutory Charges',
        title: 'Automatic Tax & Fee Breakdown',
        detail:
          'Calculates STT, Stamp Duty, GST, Exchange & SEBI charges on trades, plus AMFI scheme lookup and automated SIP schedules.',
      },
      {
        id: 'csv',
        label: 'CSV & Trade Desk',
        title: 'Bulk Import & Trade Execution',
        detail:
          'Record buys/sells with FIFO lots or bulk import/export your holdings via the Investment CSV Engine.',
      },
    ],
  },
  {
    id: 'split_cloud',
    stepNumber: '05',
    shortLabel: 'Split & Sync',
    title: 'Split Expenses, Constant Link & Cloud Sync',
    category: 'Shared Groups',
    summary:
      'Share one constant Secret Link or 8-character code per group. Joiners auto-match or pick a slot without duplicates, and every bill syncs to your Passbook and Debts.',
    facilityId: 'debts_group_split',
    liveTrackId: 'split_expenses',
    actionLabel: 'Show Live on Groups',
    icon: Users,
    accentText: 'text-teal-700 dark:text-teal-300',
    accentBg: 'bg-teal-600',
    hotspots: [
      {
        id: 'invite',
        label: 'Constant Link & Code',
        title: 'One Permanent Invite Shared by Any Member',
        detail:
          'Each group keeps one constant Secret Link and 8-character Joining Code. Exact Google name matches auto-select; otherwise joiners pick a pending slot or join as a new member.',
      },
      {
        id: 'ledger_sync',
        label: 'Passbook & Debt Sync',
        title: 'Zero Double-Entry Overhead',
        detail:
          'Your personal share logs to Passbook, friend shares update Debts, and Settle Up transfers stay protected from accidental standalone Passbook deletion.',
      },
      {
        id: 'lifecycle',
        label: 'Delete & Restore',
        title: 'Settled Cloud Delete, Restore & Hard Purge',
        detail:
          'Settled groups can be deleted globally (moving to every member’s Deleted tab with Restore & Re-upload), or permanently purged locally with all linked Passbook/Debt entries.',
      },
    ],
  },
  {
    id: 'analytics',
    stepNumber: '06',
    shortLabel: 'Analytics',
    title: 'Analytics, Calendar & More Tools',
    category: 'Insights & Planning',
    summary:
      'Visualize 6-month income vs spend curves, explore daily cashflows on the Spend Calendar, cap categories with Budgets, and open More Tools for Loans, Net Worth & Backups.',
    facilityId: 'budgeting_limits',
    liveTrackId: 'analytics_tools',
    actionLabel: 'Show Live on Analytics',
    icon: PieChart,
    accentText: 'text-amber-700 dark:text-amber-300',
    accentBg: 'bg-amber-600',
    hotspots: [
      {
        id: 'calendar',
        label: 'Spend Calendar',
        title: 'Daily Net Income vs Expense Grid',
        detail:
          'Spot heavy spend weekends and no-spend streaks at a glance; tap any date cell to inspect that day’s entries.',
      },
      {
        id: 'budget',
        label: 'Monthly Budgets',
        title: 'Category Caps & 80% Alerts',
        detail:
          'Copy last month’s caps in one tap and get early amber/rose warnings in Reminders & Alerts before overspending.',
      },
      {
        id: 'dossier',
        label: 'PDF & More Tools',
        title: 'Printable A4 Reports, Loans & Vault',
        detail:
          'Generate A4 financial PDFs or open More Tools (⋮) in the top bar for Loans, Net Worth, AES-256 Backups & Recycle Bin.',
      },
    ],
  },
];

export const GraphicalAppTour: React.FC<{ callbacks: TourActionCallbacks }> = ({ callbacks }) => {
  const { startLiveTour } = useApp();
  const [stepIndex, setStepIndex] = useState(0);
  const currentStop = TOUR_STOPS[stepIndex];
  const [selectedHotspotId, setSelectedHotspotId] = useState<string>(currentStop.hotspots[0].id);

  const handleSelectStep = (idx: number) => {
    setStepIndex(idx);
    setSelectedHotspotId(TOUR_STOPS[idx].hotspots[0].id);
  };

  const activeHotspot =
    currentStop.hotspots.find((h) => h.id === selectedHotspotId) ?? currentStop.hotspots[0];

  const renderGraphic = () => {
    switch (currentStop.id) {
      case 'add_expense':
        return (
          <div className="space-y-3 select-none">
            <div
              onClick={() => setSelectedHotspotId('fab')}
              className={`rounded-2xl p-3.5 border transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                activeHotspot.id === 'fab'
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">Step 1 · Bottom Bar "+" Trigger</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Always centered at the bottom of your screen
                </div>
              </div>
              <div className="w-10 h-10 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
                <Plus className="w-5 h-5" />
              </div>
            </div>

            <div
              onClick={() => setSelectedHotspotId('type_amt')}
              className={`rounded-2xl p-3.5 border transition-colors cursor-pointer space-y-2.5 ${
                activeHotspot.id === 'type_amt'
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-center">
                <div className="py-1.5 rounded-lg bg-rose-600 text-white">Expense</div>
                <div className="py-1.5 rounded-lg text-slate-500 dark:text-slate-400">Income</div>
                <div className="py-1.5 rounded-lg text-slate-500 dark:text-slate-400">Transfer</div>
              </div>
              <div className="flex items-center justify-between rounded-xl bg-white dark:bg-slate-900 px-3 py-2 border border-slate-200 dark:border-slate-700 tabular-nums">
                <span className="text-xs text-slate-500 dark:text-slate-400">Step 2–3 · Amount</span>
                <span className="text-base font-black text-slate-900 dark:text-white">₹1,250</span>
              </div>
            </div>

            <div
              onClick={() => setSelectedHotspotId('acc_save')}
              className={`rounded-2xl p-3.5 border transition-colors cursor-pointer space-y-2 ${
                activeHotspot.id === 'acc_save'
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-xl bg-white dark:bg-slate-900 px-2.5 py-2 border border-slate-200 dark:border-slate-700">
                  <div className="text-slate-500 dark:text-slate-400">Step 4 · Account</div>
                  <div className="font-bold text-slate-900 dark:text-white mt-0.5">HDFC Savings</div>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 px-2.5 py-2 border border-slate-200 dark:border-slate-700">
                  <div className="text-slate-500 dark:text-slate-400">Category</div>
                  <div className="font-bold text-slate-900 dark:text-white mt-0.5">Food & Dining</div>
                </div>
              </div>
              <div className="rounded-xl bg-emerald-600 text-white py-2 px-3 text-center text-xs font-bold flex items-center justify-center gap-1.5">
                <Check className="w-3.5 h-3.5" />
                <span>Step 5 · Save Transaction</span>
              </div>
            </div>
          </div>
        );

      case 'cockpit':
        return (
          <div className="space-y-3 select-none">
            <div
              onClick={() => setSelectedHotspotId('formula')}
              className={`rounded-2xl p-4 border transition-colors cursor-pointer ${
                activeHotspot.id === 'formula'
                  ? 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <span>Net Liquid Wealth</span>
                <span className="tabular-nums text-emerald-600 dark:text-emerald-400">Formula Active</span>
              </div>
              <div className="mt-1 text-2xl font-black text-slate-900 dark:text-white tabular-nums">
                ₹1,84,500
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                <div className="rounded-xl bg-white dark:bg-slate-900 px-2.5 py-2 border border-slate-200/80 dark:border-slate-700/70">
                  <div className="text-slate-500 dark:text-slate-400">Bank + Cash</div>
                  <div className="font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">₹1,92,000</div>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 px-2.5 py-2 border border-slate-200/80 dark:border-slate-700/70">
                  <div className="text-slate-500 dark:text-slate-400">Demat Cash</div>
                  <div className="font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">₹11,000</div>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 px-2.5 py-2 border border-rose-200 dark:border-rose-900/60">
                  <div className="text-rose-600 dark:text-rose-400">Card Dues</div>
                  <div className="font-bold text-rose-600 dark:text-rose-400 tabular-nums mt-0.5">−₹18,500</div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div
                onClick={() => setSelectedHotspotId('velocity')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'velocity'
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">MTD Velocity</div>
                <div className="mt-2 space-y-2">
                  <div>
                    <div className="flex justify-between text-[11px] tabular-nums">
                      <span className="text-slate-600 dark:text-slate-300">Income</span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">₹95,000</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 mt-1 overflow-hidden">
                      <div className="h-full w-4/5 bg-emerald-500 rounded-full" />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] tabular-nums">
                      <span className="text-slate-600 dark:text-slate-300">Expenses</span>
                      <span className="font-bold text-rose-600 dark:text-rose-400">₹34,200</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 mt-1 overflow-hidden">
                      <div className="h-full w-2/5 bg-rose-500 rounded-full" />
                    </div>
                  </div>
                </div>
              </div>

              <div
                onClick={() => setSelectedHotspotId('widgets')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'widgets'
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/35 border-emerald-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between">
                  <span>⌘K & Navigation</span>
                  <Search className="w-3.5 h-3.5 text-slate-400" />
                </div>
                <div className="mt-2 space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between rounded-lg bg-white dark:bg-slate-900 px-2 py-1 border border-slate-200/80 dark:border-slate-700">
                    <span className="font-medium text-slate-700 dark:text-slate-200">⌘K Command Finder</span>
                    <Check className="w-3 h-3 text-emerald-500" />
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-white dark:bg-slate-900 px-2 py-1 border border-slate-200/80 dark:border-slate-700">
                    <span className="font-medium text-slate-700 dark:text-slate-200">4-Slot Bottom Tabs</span>
                    <Check className="w-3 h-3 text-emerald-500" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

      case 'passbook':
        return (
          <div className="space-y-3 select-none">
            <div
              onClick={() => setSelectedHotspotId('search')}
              className={`flex items-center justify-between rounded-xl px-3.5 py-2.5 border transition-colors cursor-pointer ${
                activeHotspot.id === 'search'
                  ? 'bg-blue-50/70 dark:bg-blue-950/35 border-blue-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <Search className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Search HDFC, SIP, Goa Trip, ₹2,500...</span>
              </div>
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500">
                ⌘K
              </kbd>
            </div>

            <div
              onClick={() => setSelectedHotspotId('running')}
              className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                activeHotspot.id === 'running'
                  ? 'bg-blue-50/70 dark:bg-blue-950/35 border-blue-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-2">
                <span>HDFC Savings · Running Passbook</span>
                <span className="tabular-nums text-slate-700 dark:text-slate-200">Bal ₹1,42,000</span>
              </div>
              <div className="space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between rounded-xl bg-white dark:bg-slate-900 px-3 py-2 border border-slate-200/80 dark:border-slate-700">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">Salary Credit</div>
                    <div className="text-[10px] text-slate-400">Income · Auto-credited</div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-bold text-emerald-600 dark:text-emerald-400">+₹95,000</div>
                    <div className="text-[10px] text-slate-400">Bal ₹1,44,500</div>
                  </div>
                </div>
                <div className="flex items-center justify-between rounded-xl bg-white dark:bg-slate-900 px-3 py-2 border border-slate-200/80 dark:border-slate-700">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">HDFC → Cash Wallet</div>
                    <div className="text-[10px] text-slate-400">Self Transfer · Not counted as spend</div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-bold text-blue-600 dark:text-blue-400">⇄ ₹2,500</div>
                    <div className="text-[10px] text-slate-400">Bal ₹1,42,000</div>
                  </div>
                </div>
              </div>
            </div>

            <div
              onClick={() => setSelectedHotspotId('utilization')}
              className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                activeHotspot.id === 'utilization'
                  ? 'bg-blue-50/70 dark:bg-blue-950/35 border-blue-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span className="text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5 text-rose-500" />
                  Credit Card Utilization Guard
                </span>
                <span className="tabular-nums font-bold text-emerald-600 dark:text-emerald-400">18% Used · Healthy</span>
              </div>
              <div className="mt-2 h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden relative">
                <div className="h-full w-[18%] bg-emerald-500 rounded-full" />
                <div className="absolute top-0 bottom-0 left-[30%] w-0.5 bg-amber-500" title="30% Safe Cap" />
              </div>
              <div className="mt-1.5 flex justify-between text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                <span>Billed/Unbilled ₹18,000</span>
                <span>30% Safe Line · Limit ₹1,00,000</span>
              </div>
            </div>
          </div>
        );

      case 'investments':
        return (
          <div className="space-y-3 select-none">
            <div
              onClick={() => setSelectedHotspotId('allocation')}
              className={`rounded-2xl p-4 border transition-colors cursor-pointer ${
                activeHotspot.id === 'allocation'
                  ? 'bg-violet-50/70 dark:bg-violet-950/35 border-violet-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Portfolio Valuation</div>
                  <div className="text-xl font-black text-slate-900 dark:text-white tabular-nums mt-0.5">₹14,62,400</div>
                </div>
                <div className="text-right tabular-nums">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Portfolio XIRR</div>
                  <div className="text-sm font-black text-emerald-600 dark:text-emerald-400">+16.4% p.a.</div>
                </div>
              </div>
              <div className="mt-3 flex h-3 rounded-full overflow-hidden gap-0.5">
                <div className="w-[46%] bg-violet-600" title="Stocks" />
                <div className="w-[32%] bg-emerald-500" title="Mutual Funds" />
                <div className="w-[12%] bg-amber-500" title="SGB Gold" />
                <div className="w-[10%] bg-blue-500" title="Bonds & PF" />
              </div>
              <div className="mt-2.5 grid grid-cols-4 gap-1.5 text-[10px] text-slate-600 dark:text-slate-300 tabular-nums">
                <div>Stocks 46%</div>
                <div>MF/SIP 32%</div>
                <div>SGB 12%</div>
                <div>PF/Bond 10%</div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div
                onClick={() => setSelectedHotspotId('charges')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'charges'
                    ? 'bg-violet-50/70 dark:bg-violet-950/35 border-violet-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Statutory Tax Engine</div>
                <div className="mt-2 space-y-1 text-[11px] tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">STT & Stamp</span>
                    <span className="font-semibold text-slate-900 dark:text-white">₹115.00</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-slate-400">SEBI + GST</span>
                    <span className="font-semibold text-slate-900 dark:text-white">₹18.40</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 dark:border-slate-700 pt-1">
                    <span className="font-bold text-slate-700 dark:text-slate-200">AMFI NAV</span>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400">Auto-Sync</span>
                  </div>
                </div>
              </div>

              <div
                onClick={() => setSelectedHotspotId('csv')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'csv'
                    ? 'bg-violet-50/70 dark:bg-violet-950/35 border-violet-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Trade & SIP Desk</div>
                <div className="mt-2 space-y-1.5 text-[11px]">
                  <div className="rounded-lg bg-white dark:bg-slate-900 px-2.5 py-1.5 border border-slate-200/80 dark:border-slate-700 font-medium text-slate-800 dark:text-slate-200">
                    FIFO Buy/Sell Lots
                  </div>
                  <div className="rounded-lg bg-white dark:bg-slate-900 px-2.5 py-1.5 border border-slate-200/80 dark:border-slate-700 font-medium text-slate-800 dark:text-slate-200">
                    Monthly SIP Scheduler
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

      case 'split_cloud':
        return (
          <div className="space-y-3 select-none">
            <div
              onClick={() => setSelectedHotspotId('invite')}
              className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                activeHotspot.id === 'invite'
                  ? 'bg-teal-50/70 dark:bg-teal-950/35 border-teal-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1.5 text-teal-700 dark:text-teal-300">
                  <Link2 className="w-3.5 h-3.5" />
                  1. Constant Group Invite Flow
                </span>
                <span className="font-mono font-bold text-slate-700 dark:text-slate-200">CODE: GOA8X2K9</span>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-2 text-[10px]">
                <div className="rounded-xl bg-white dark:bg-slate-900 p-2 border border-slate-200 dark:border-slate-700">
                  <div className="font-bold text-slate-900 dark:text-white">Share Link/Code</div>
                  <div className="text-slate-500 dark:text-slate-400 mt-0.5">Any member can share</div>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 p-2 border border-slate-200 dark:border-slate-700">
                  <div className="font-bold text-slate-900 dark:text-white">Smart Slot Match</div>
                  <div className="text-slate-500 dark:text-slate-400 mt-0.5">Pick slot or join new</div>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 p-2 border border-teal-300 dark:border-teal-800">
                  <div className="font-bold text-teal-700 dark:text-teal-300">Zero Duplicates</div>
                  <div className="text-slate-500 dark:text-slate-400 mt-0.5">Claims pending slot</div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div
                onClick={() => setSelectedHotspotId('ledger_sync')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'ledger_sync'
                    ? 'bg-teal-50/70 dark:bg-teal-950/35 border-teal-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">2. Auto Ledger Link</div>
                <div className="mt-2 space-y-1.5 text-[11px]">
                  <div className="rounded-lg bg-white dark:bg-slate-900 px-2.5 py-1.5 border border-slate-200/80 dark:border-slate-700 flex justify-between tabular-nums">
                    <span className="text-slate-600 dark:text-slate-300">My Share → Passbook</span>
                    <span className="font-bold text-slate-900 dark:text-white">₹600</span>
                  </div>
                  <div className="rounded-lg bg-white dark:bg-slate-900 px-2.5 py-1.5 border border-slate-200/80 dark:border-slate-700 flex justify-between tabular-nums">
                    <span className="text-slate-600 dark:text-slate-300">Friend Due → Debts</span>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400">+₹1,200</span>
                  </div>
                </div>
              </div>

              <div
                onClick={() => setSelectedHotspotId('lifecycle')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'lifecycle'
                    ? 'bg-teal-50/70 dark:bg-teal-950/35 border-teal-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">3. Safe Delete Lifecycle</div>
                <div className="mt-2 space-y-1.5 text-[10px]">
                  <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200 font-medium">
                    <Cloud className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                    <span>Settled → Cloud Soft Delete</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-200 font-medium">
                    <RotateCcw className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                    <span>Restore & Re-upload Anytime</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-medium">
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Hard Delete Purges Linked Entries</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );

      case 'analytics':
      default:
        return (
          <div className="space-y-3 select-none">
            <div className="grid grid-cols-2 gap-3">
              <div
                onClick={() => setSelectedHotspotId('calendar')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'calendar'
                    ? 'bg-amber-50/70 dark:bg-amber-950/35 border-amber-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between mb-2">
                  <span>Spend Calendar</span>
                  <CalendarDays className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                </div>
                <div className="grid grid-cols-4 gap-1 text-[10px] tabular-nums text-center">
                  {[
                    { d: '01', v: '+95k', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
                    { d: '02', v: '−450', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300' },
                    { d: '03', v: '₹0', cls: 'bg-white dark:bg-slate-900 text-slate-400' },
                    { d: '04', v: '−2.1k', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300' },
                  ].map((cell) => (
                    <div key={cell.d} className={`rounded-lg py-1 px-1 ${cell.cls}`}>
                      <div className="font-bold">{cell.d}</div>
                      <div className="text-[9px]">{cell.v}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div
                onClick={() => setSelectedHotspotId('budget')}
                className={`rounded-2xl p-3.5 border transition-colors cursor-pointer ${
                  activeHotspot.id === 'budget'
                    ? 'bg-amber-50/70 dark:bg-amber-950/35 border-amber-500/60'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-2">Monthly Budgets</div>
                <div className="space-y-2.5 text-[11px] tabular-nums">
                  <div>
                    <div className="flex justify-between">
                      <span className="font-medium text-slate-700 dark:text-slate-200">Groceries</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold">62%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 mt-1 overflow-hidden">
                      <div className="h-full w-[62%] bg-emerald-500 rounded-full" />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between">
                      <span className="font-medium text-slate-700 dark:text-slate-200">Dining Out</span>
                      <span className="text-amber-600 dark:text-amber-400 font-bold">86% Alert</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 mt-1 overflow-hidden">
                      <div className="h-full w-[86%] bg-amber-500 rounded-full" />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div
              onClick={() => setSelectedHotspotId('dossier')}
              className={`rounded-2xl p-3.5 border transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                activeHotspot.id === 'dossier'
                  ? 'bg-amber-50/70 dark:bg-amber-950/35 border-amber-500/60'
                  : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
              }`}
            >
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">A4 Executive PDF & More Tools (⋮)</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Reports, Loans, Net Worth, Biometric Lock, AES-256 Backups & Recycle Bin
                </div>
              </div>
              <BarChart3 className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0" />
            </div>
          </div>
        );
    }
  };

  const Icon = currentStop.icon;

  const workflowTracks = LIVE_TOUR_TRACKS.filter((t) => t.group === 'workflow');
  const moduleTracks = LIVE_TOUR_TRACKS.filter((t) => t.group === 'module');

  const renderTrackCard = (track: (typeof LIVE_TOUR_TRACKS)[number]) => {
    const TrackIcon = track.id === 'full' ? Compass : TRACK_ICON_MAP[track.id];
    const isPrimary = track.id === 'add_expense';
    return (
      <button
        key={track.id}
        type="button"
        onClick={() => startLiveTour(track.id)}
        className={`min-h-[88px] p-3.5 rounded-xl border text-left transition-all cursor-pointer flex items-start justify-between gap-3 group ${
          isPrimary
            ? 'border-emerald-500/50 bg-emerald-50/50 dark:bg-emerald-950/25 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
            : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              isPrimary
                ? 'bg-emerald-600 text-white'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
            }`}
          >
            <TrackIcon className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
              {track.title}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2 leading-relaxed">
              {track.subtitle}
            </p>
            <div className="mt-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1 tabular-nums">
              <span>{track.stepCount} Steps · Feature Tour</span>
              <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" />
            </div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="space-y-5">
      {/* Combined Full App Tour Hero Launcher */}
      <div className="rounded-2xl border border-emerald-500/35 bg-gradient-to-br from-emerald-50 via-white to-teal-50/70 dark:from-emerald-950/40 dark:via-slate-900 dark:to-slate-900 p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>Combined Full App Tour · {LIVE_TOUR_TRACKS.length} Feature Chapters · {ALL_LIVE_TOUR_STEPS.length} Steps</span>
            </div>
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-snug">
              Pick Any Feature Tour Below—or Take the Combined Full App Tour
            </h3>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Every feature has its own short 2–5 step interactive guide directly on live screens. Want everything in one walkthrough? Launch the Combined Full App Tour with a built-in chapter switcher.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => startLiveTour('add_expense')}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer shadow-sm transition-colors"
            >
              <Play className="w-4 h-4 fill-current shrink-0" />
              <span>Add Expense (5 Steps)</span>
            </button>
            <button
              type="button"
              onClick={() => startLiveTour('full')}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-100 text-white dark:text-slate-900 text-xs sm:text-sm font-bold flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Compass className="w-4 h-4 shrink-0" />
              <span>Combined Full App Tour ({ALL_LIVE_TOUR_STEPS.length} Steps)</span>
            </button>
          </div>
        </div>
      </div>

      {/* Feature-Wise Live Tours (Self-Contained per Feature) */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-5">
        <div className="space-y-3">
          <div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">
              Feature-Wise Step-by-Step Workflows
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Standalone interactive guides focused on one task at a time—finishes cleanly when that feature’s steps end
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {workflowTracks.map(renderTrackCard)}
          </div>
        </div>

        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
          <div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">
              Feature-Wise Screen & Dashboard Overviews
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Quick 2–3 step spotlights explaining key cards and toolbars on each main screen
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {moduleTracks.map(renderTrackCard)}
          </div>
        </div>
      </div>

      {/* Interactive Graphical Preview & Stop Inspector */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {TOUR_STOPS.map((stop, idx) => {
            const isCurrent = idx === stepIndex;
            const StopIcon = stop.icon;
            return (
              <button
                key={stop.id}
                type="button"
                onClick={() => handleSelectStep(idx)}
                className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isCurrent
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <StopIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="tabular-nums">{stop.stepNumber}.</span>
                <span>{stop.shortLabel}</span>
              </button>
            );
          })}
        </div>

        <div className="p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-between rounded-2xl p-4 sm:p-5 bg-slate-100/70 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2 mb-3 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold">Quick Preview · Tap any block to inspect</span>
              <span className="tabular-nums font-mono">
                {stepIndex + 1} / {TOUR_STOPS.length}
              </span>
            </div>

            {renderGraphic()}

            <div className="mt-4 pt-3 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap gap-1.5">
              {currentStop.hotspots.map((hotspot) => {
                const active = hotspot.id === activeHotspot.id;
                return (
                  <button
                    key={hotspot.id}
                    type="button"
                    onClick={() => setSelectedHotspotId(hotspot.id)}
                    className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      active
                        ? `${currentStop.accentBg} text-white`
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {hotspot.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl ${currentStop.accentBg} text-white flex items-center justify-center shrink-0`}>
                  <Icon className="w-5 h-5" />
                </div>
                <div>
                  <div className={`text-xs font-semibold ${currentStop.accentText}`}>
                    Topic {currentStop.stepNumber} · {currentStop.category}
                  </div>
                  <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-snug">
                    {currentStop.title}
                  </h3>
                </div>
              </div>

              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {currentStop.summary}
              </p>

              <div className="rounded-xl p-3.5 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/70 space-y-1">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  {activeHotspot.title}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {activeHotspot.detail}
                </p>
              </div>
            </div>

            <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => startLiveTour(currentStop.liveTrackId)}
                  className={`min-h-[44px] flex-1 px-4 py-2 rounded-xl ${currentStop.accentBg} hover:opacity-95 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-opacity`}
                >
                  <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                  <span>{currentStop.actionLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => callbacks.onOpenReferenceItem(currentStop.facilityId)}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5 shrink-0" />
                  <span>Full Rules</span>
                </button>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={stepIndex === 0}
                  onClick={() => handleSelectStep(Math.max(0, stepIndex - 1))}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleSelectStep(stepIndex < TOUR_STOPS.length - 1 ? stepIndex + 1 : 0)
                  }
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
                >
                  <span>{stepIndex < TOUR_STOPS.length - 1 ? 'Next Topic' : 'Back to Topic 1'}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
