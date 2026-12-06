import React, { useState } from 'react';
import {
  ArrowRight,
  Users,
  Landmark,
  BookOpen,
  ArrowLeftRight,
  TrendingUp,
  Layers,
  Shield,
  Scale,
  BarChart3,
  Target,
  Wallet,
  Lock,
  Cloud,
  Smartphone,
  CheckCircle2,
  ReceiptIndianRupee,
  LifeBuoy,
  Mail,
  ExternalLink,
} from 'lucide-react';
import { SiteHeader } from '../components/web/SiteHeader';
import { SiteFooter } from '../components/web/SiteFooter';
import { DownloadAppModal } from '../components/web/DownloadAppModal';
import { navigateTo } from '../utils/webRoutes';

interface AndroidFeatureItem {
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const ANDROID_FEATURES: AndroidFeatureItem[] = [
  {
    title: 'Accounts and Banking',
    description:
      'Organize savings accounts, checking accounts, cash wallets, and credit cards with clear opening balances and bill tracking.',
    icon: Landmark,
  },
  {
    title: 'Personal Passbook',
    description:
      'Inspect a chronological running passbook per account with Indian Rupee formatting, daily reconciliation, and instant filtering.',
    icon: BookOpen,
  },
  {
    title: 'Income and Expenses',
    description:
      'Log daily inflows, household spending, and internal transfers across accounts with customizable categories and fast entry tools.',
    icon: ArrowLeftRight,
  },
  {
    title: 'Investment Portfolio',
    description:
      'Track equity holdings, transaction execution, realized gains, and portfolio allocation in one unified personal register.',
    icon: TrendingUp,
  },
  {
    title: 'Mutual Funds and SIPs',
    description:
      'Monitor AMFI mutual fund holdings alongside recurring Systematic Investment Plans and unit-level cost basis records.',
    icon: Layers,
  },
  {
    title: 'Bonds, SGBs and Provident Funds',
    description:
      'Keep structured ledgers for Sovereign Gold Bonds, fixed-income bonds, and Provident Fund contributions and maturity schedules.',
    icon: Shield,
  },
  {
    title: 'Debts and Loans',
    description:
      'Record personal IOUs, money lent or borrowed, EMI amortization schedules, and repayment settlements with contacts.',
    icon: Scale,
  },
  {
    title: 'Financial Analytics',
    description:
      'Review monthly cash flow patterns, category breakdowns, spend-income calendars, and exportable financial statements.',
    icon: BarChart3,
  },
  {
    title: 'Budget Management',
    description:
      'Set monthly spending limits across categories to compare planned targets against actual recorded expenses.',
    icon: Target,
  },
  {
    title: 'Net Worth Tracking',
    description:
      'Combine liquid banking balances, investment holdings, and outstanding liabilities into a consolidated net worth view.',
    icon: Wallet,
  },
  {
    title: 'Group Expenses',
    description:
      'Create shared ledgers, log multi-payer bills, view simplified settlements, and collaborate in real time between Android and Web.',
    icon: Users,
  },
  {
    title: 'Privacy and Data Protection',
    description:
      'Store personal finance ledgers locally on your device with optional client-side AES-256 encrypted backups to your own Google Drive.',
    icon: Lock,
  },
];

const SPLIT_CAPABILITIES = [
  'Create and manage expense groups',
  'Share expenses with friends and family',
  'Track who owes whom',
  'Settle balances',
  'Collaborate with Android app users',
];

const SUPPORT_FORM_URL = 'https://forms.gle/pXNxKHPQzKMHGtG96';
const SUPPORT_EMAIL = 'caricaturedlampoon@gmail.com';

export const HomePage: React.FC = () => {
  const [isDownloadOpen, setIsDownloadOpen] = useState(false);

  const handleOpenSplit = () => {
    navigateTo('/split');
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <SiteHeader currentRoute="home" onOpenDownloadModal={() => setIsDownloadOpen(true)} />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-slate-200/80 dark:border-slate-800/80 bg-gradient-to-b from-white via-slate-50 to-slate-50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900/40">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16 lg:py-20">
            <div className="max-w-4xl mx-auto text-center space-y-6">
                <p className="text-xs font-bold uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
                  FinSync Ji · Android Personal Finance &amp; Web Group Splitting
                </p>

                <h1
                  className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-[1.08]"
                  style={{ textWrap: 'balance' }}
                >
                  Manage Money. Simplify Life.
                </h1>

                <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl mx-auto">
                  Your complete personal finance companion for managing accounts, tracking investments, recording expenses, managing debts and sharing expenses with friends and family.
                </p>

                <div className="flex flex-wrap items-center justify-center gap-3.5 pt-2">
                  <a
                    href="https://play.google.com/store/apps/details?id=com.finsync.app"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
                  >
                    <Smartphone className="w-4 h-4" />
                    <span>Get it on Google Play</span>
                  </a>

                  <button
                    type="button"
                    onClick={handleOpenSplit}
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-sm font-bold shadow-sm transition-colors cursor-pointer"
                  >
                    <span>Open Group Expenses (Web)</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="pt-1 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <span>Local-first personal finance on Android</span>
                  <span aria-hidden="true">·</span>
                  <span>Cloud-synced Split Expenses on Web &amp; Android</span>
                  <span aria-hidden="true">·</span>
                  <span>Indian Rupee (₹) notation</span>
                </div>
            </div>
          </div>
        </section>

        {/* Primary Interactive Split Expenses Showcase Card */}
        <section className="py-12 sm:py-16">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div
              role="button"
              tabIndex={0}
              onClick={handleOpenSplit}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleOpenSplit();
                }
              }}
              aria-label="Open Split Expenses Web Application"
              className="group relative rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/70 dark:hover:border-emerald-500/70 shadow-sm hover:shadow-xl transition-all duration-200 p-7 sm:p-10 cursor-pointer overflow-hidden"
            >
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                <div className="lg:col-span-7 space-y-5">
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
                      <ReceiptIndianRupee className="w-6 h-6" />
                    </div>
                    <div>
                      <span className="text-xs font-extrabold uppercase tracking-widest text-emerald-700 dark:text-emerald-400 block">
                        Available on Web
                      </span>
                      <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                        Split Expenses Web App
                      </h2>
                    </div>
                  </div>

                  <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                    Collaborate directly in your browser with the exact same group ledger protocol used in FinSync Ji for Android—no installation required for group members.
                  </p>

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenSplit();
                      }}
                      className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold shadow-sm transition-colors cursor-pointer"
                    >
                      <span>Open Split Expenses</span>
                      <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                    </button>
                  </div>
                </div>

                <div className="lg:col-span-5">
                  <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/60 p-5 sm:p-6 space-y-3">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Core Capabilities
                    </div>
                    <ul className="space-y-2.5">
                      {SPLIT_CAPABILITIES.map((item) => (
                        <li key={item} className="flex items-center gap-2.5 text-sm font-semibold text-slate-800 dark:text-slate-200">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Android Application Features Showcase (12 Informational Cards) */}
        <section id="features" className="py-12 sm:py-16 border-t border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900/25">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs font-bold uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
                Android Application Showcase
              </p>
              <h2
                className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 dark:text-white"
                style={{ textWrap: 'balance' }}
              >
                Built for Comprehensive Personal Finance on Android
              </h2>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed">
                Alongside shared web group splitting, the FinSync Ji Android application unifies everyday banking, Indian investments, loans, and analytics on your device.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {ANDROID_FEATURES.map((feature) => {
                const Icon = feature.icon;
                return (
                  <article
                    key={feature.title}
                    className="rounded-2xl bg-slate-50/70 dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 p-6 space-y-3 hover:border-slate-300 dark:hover:border-slate-700 transition-colors"
                  >
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 flex items-center justify-center">
                      <Icon className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white tracking-tight">
                      {feature.title}
                    </h3>
                    <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                      {feature.description}
                    </p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* Privacy & Sync Architecture Section */}
        <section id="privacy-architecture" className="py-14 sm:py-18 border-t border-slate-200/80 dark:border-slate-800/80">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs font-bold uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
                Architecture &amp; Transparency
              </p>
              <h2
                className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white"
                style={{ textWrap: 'balance' }}
              >
                Local-First Personal Finance. Cloud-Synced Group Sharing.
              </h2>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed">
                FinSync Ji separates private personal accounting from multi-user shared expenses so you retain device ownership while collaborating cleanly with groups.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-7 space-y-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 flex items-center justify-center">
                    <Lock className="w-5 h-5" />
                  </div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                    Local-First Personal Finance (Android)
                  </h3>
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Personal bank accounts, transaction passbooks, mutual funds, SGBs, PF records, budgets, and private debts are stored directly on your Android device. When you choose to create cloud backups, data is encrypted client-side with AES-256-GCM before optional upload to your own Google Drive.
                </p>
              </div>

              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-7 space-y-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 flex items-center justify-center">
                    <Cloud className="w-5 h-5" />
                  </div>
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                    Cloud-Synced Group Expenses (Android &amp; Web)
                  </h3>
                </div>
                <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Because shared expense groups require live collaboration across different people and devices, published Group Expenses data (group metadata, member lists, shared expenses, settlement transfers, and joining invitations) is synchronized through authenticated Firebase Cloud Firestore alongside local browser caching for offline resilience.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Support & Feedback Section */}
        <section id="support" className="py-12 sm:py-16 border-t border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900/25">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="rounded-3xl bg-slate-50/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm p-7 sm:p-10">
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
                <div className="space-y-4 max-w-2xl">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
                      <LifeBuoy className="w-5 h-5" />
                    </div>
                    <div>
                      <span className="text-xs font-extrabold uppercase tracking-widest text-emerald-700 dark:text-emerald-400 block">
                        Support &amp; Feedback
                      </span>
                      <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                        We&apos;re Here to Help
                      </h2>
                    </div>
                  </div>

                  <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
                    Have a question, bug report, or feature suggestion for FinSync Ji on Android or Split Expenses on the web? Send your feedback through our official form or reach our support team directly at {SUPPORT_EMAIL}.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <a
                    href={SUPPORT_FORM_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-6 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold shadow-sm transition-colors"
                  >
                    <span>Open Feedback Form</span>
                    <ExternalLink className="w-4 h-4" />
                  </a>

                  <a
                    href={`mailto:${SUPPORT_EMAIL}`}
                    className="inline-flex items-center gap-2 px-5 py-3.5 rounded-2xl bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-sm font-bold transition-colors"
                  >
                    <Mail className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span>Email Support</span>
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter onOpenDownloadModal={() => setIsDownloadOpen(true)} />
      <DownloadAppModal isOpen={isDownloadOpen} onClose={() => setIsDownloadOpen(false)} />
    </div>
  );
};
