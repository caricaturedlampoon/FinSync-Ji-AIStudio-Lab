import React from 'react';
import {
  CalendarClock,
  Coins,
  Landmark,
  PieChart,
  Receipt,
  TrendingUp,
  Users,
} from 'lucide-react';
import { AppFeatureId } from '../types';

export interface AppFeatureMetadata {
  id: AppFeatureId;
  name: string;
  shortName: string;
  description: string;
  hides: string;
  icon: React.ComponentType<{ className?: string }>;
  colorClass: string;
}

export const ALL_APP_FEATURES: AppFeatureMetadata[] = [
  {
    id: 'expense_entry',
    name: '1. Expense / Income Entry',
    shortName: 'Expense / Income Entry',
    description:
      'Transaction recording forms, quick + floating action button, expense & income tracking, and passbook transfers.',
    hides:
      'Hides the floating "+" button from bottom nav, and quick transaction buttons from passbooks and dashboard.',
    icon: Receipt,
    colorClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  },
  {
    id: 'analytics',
    name: '2. Analytics & Visual Insights',
    shortName: 'Analytics & Visual Insights',
    description:
      'Deep financial analytics, monthly cashflow metrics, top category spending insights, and savings trends.',
    hides:
      'Hides the Analytics tab from bottom navigation and Category Spending Insights widget from the dashboard.',
    icon: PieChart,
    colorClass: 'bg-purple-500/10 text-purple-600 dark:text-purple-400',
  },
  {
    id: 'accounts',
    name: '3. Bank Accounts & Passbooks',
    shortName: 'Bank Accounts & Passbooks',
    description:
      'Bank passbooks, cash wallets, credit card limit & utilization tracker, and balance adjustment audits.',
    hides:
      'Hides the Accounts tab from bottom navigation and Bank Accounts strip from the dashboard.',
    icon: Landmark,
    colorClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  },
  {
    id: 'investments',
    name: '4. Investments & Portfolio',
    shortName: 'Investments & Portfolio',
    description:
      'Equities & stocks, mutual funds, gold bonds, live closing NAV auto-syncing, SIP schedules, and XIRR.',
    hides:
      'Hides the Investments tab from bottom navigation and Investment highlights from the dashboard.',
    icon: TrendingUp,
    colorClass: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
  },
  {
    id: 'debts',
    name: '5. Debts & Loans Ledger',
    shortName: 'Debts & Loans Ledger',
    description:
      'Personal lending and borrowing records, contact balance ledgers, repayment logs, and due date reminders.',
    hides:
      'Hides the Debts tab, header menu shortcut, and Debts & Loans overview card from the dashboard.',
    icon: Coins,
    colorClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  },
  {
    id: 'split_expenses',
    name: '6. Split Expenses (Groups)',
    shortName: 'Split Expenses (Groups)',
    description:
      'Group bill splitting (equal, exact, percentage, shares), trip expenses, flatmate budgets, and settlement calculations.',
    hides:
      'Hides the Split Expenses tab and group shortcuts from the header options menu.',
    icon: Users,
    colorClass: 'bg-teal-500/10 text-teal-600 dark:text-teal-400',
  },
  {
    id: 'recurring',
    name: '7. Recurring Transactions',
    shortName: 'Recurring Transactions',
    description:
      'Automated recurring bills, monthly house rent, scheduled salaries, and background offline execution engine.',
    hides:
      'Hides the Recurring Schedules shortcut and execution notifications from menus and dashboard.',
    icon: CalendarClock,
    colorClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  },
];

export function getDefaultFeatureLocks(): Record<AppFeatureId, boolean> {
  return {
    expense_entry: true,
    analytics: true,
    accounts: true,
    investments: true,
    debts: true,
    split_expenses: true,
    recurring: true,
  };
}
