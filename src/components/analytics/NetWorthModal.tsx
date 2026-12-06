import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { useAppData, useAppActions } from '../../context/AppContext';
import { ChartTooltipSurface, CurrencyChartTooltip, chartTooltipWrapperStyle } from '../common/ChartTooltip';
import { dismissChartTooltips } from '../../services/chartTooltipInteraction';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { useRegisterSubscreen } from '../../navigation/NavigationContext';
import {
  X,
  ArrowLeft,
  ArrowRight,
  Lock,
  Scale,
  Landmark,
  CreditCard,
  HandCoins,
  Coins,
  TrendingUp,
  Calculator,
  ArrowUpRight,
  ArrowDownRight,
  PieChart as PieChartIcon,
  BarChart3,
  Calendar,
  Layers,
  ChevronRight,
  Info,
  CheckCircle2,
  Sparkles,
  ShieldCheck,
  TrendingDown,
  Printer,
  Download,
  Activity,
  FileText,
  Eye,
  History,
  CalendarDays,
  RotateCcw,
  Clock,
  ExternalLink,
  Wallet,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { formatINR, formatCompactINR, formatDate, parseDate, toInputDate } from '../../utils/formatters';
import { useOptionalGroupExpenseContext } from '../../context/GroupExpenseContext';
import { useDebtGroupInputs } from '../../hooks/useDebtGroupInputs';
import { deriveGroupDebtOverviews, mergeDebtLedgerContacts } from '../../utils/groupDebtSummary';
import { InvestmentHolding, Account, Debt, Loan, DEFAULT_NETWORTH_CARDS } from '../../types';
import { IconRenderer } from '../common/IconRenderer';
import {
  printNetWorthPDF,
  exportNetWorthPDF,
  downloadNetWorthHTML,
  generateNetWorthHTML,
  NetWorthExportData,
} from '../../utils/netWorthExportEngine';

interface NetWorthModalProps {
  isOpen: boolean;
  onClose: () => void;
  embedded?: boolean;
}

type TimelinePeriod = 'week' | 'month' | 'year' | 'all';
type ChartMetric = 'net_worth' | 'assets' | 'liabilities';
type LineChartMetric = 'net_worth' | 'assets' | 'liabilities' | 'compare';

interface NetWorthGrowthPoint {
  label: string;
  fullDate: string;
  netWorth: number;
  net_worth: number;
  assets: number;
  liabilities: number;
  growth: number;
  growthPercent: number;
  rawTime: number;
}

export const NetWorthModal: React.FC<NetWorthModalProps> = ({ isOpen, onClose, embedded = false }) => {
  const {
    accounts,
    transactions,
    debts,
    holdings,
    loans,
    userProfile,
    settings,
  } = useAppData();
  const groupCtx = useOptionalGroupExpenseContext();
  const { inputs: groupDebtInputs } = useDebtGroupInputs(groupCtx?.groupUser?.uid ?? 'user_me', isOpen && Boolean(groupCtx?.isGroupAuthReady));
  const {
    getHoldingMarketPrice,
    showToast,
    setActiveTab,
    setSelectedAccountId,
    setSelectedHoldingId,
    setIsDebtsModalOpen,
    setIsLoansModalOpen,
    clearModalOpenedFromTools,
    setIsExtendedToolsOpen,
    openHtmlReportViewer,
    openSettingsTab,
    setIsCustomizeModalOpen,
  } = useAppActions();

  const [hasOpenedOnce, setHasOpenedOnce] = useState(isOpen);

  const netWorthCards = useMemo(() => {
    if (!hasOpenedOnce) return [];
    const list = settings.netWorthCards && settings.netWorthCards.length > 0
      ? settings.netWorthCards
      : DEFAULT_NETWORTH_CARDS;
    return [...list].sort((a, b) => a.order - b.order);
  }, [settings.netWorthCards, hasOpenedOnce]);

  const [growthPeriod, setGrowthPeriod] = useState<TimelinePeriod>('month');
  const [lineTimeline, setLineTimeline] = useState<'month' | 'year' | 'all'>('month');
  const [pieMode, setPieMode] = useState<'assets' | 'assets_vs_liabilities'>('assets');
  const [barMetric, setBarMetric] = useState<ChartMetric>('net_worth');
  const [lineMetric, setLineMetric] = useState<LineChartMetric>('compare');
  const [isExporting, setIsExporting] = useState(false);
  const [isChartsReady, setIsChartsReady] = useState(false);

  // Historical Net Worth Snapshot Screen States
  const [historicalViewDate, setHistoricalViewDate] = useState<string | null>(null);
  const [historicalComponentTab, setHistoricalComponentTab] = useState<'accounts' | 'investments' | 'debts' | 'loans'>('accounts');
  const [componentSearchQuery, setComponentSearchQuery] = useState('');
  useEffect(() => {
    dismissChartTooltips();
  }, [isOpen, growthPeriod, lineTimeline, pieMode, barMetric, lineMetric, historicalViewDate, historicalComponentTab, componentSearchQuery]);
  const [selectedDateInput, setSelectedDateInput] = useState<string>(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return toInputDate(d);
  });

  // Register Tier 2 subscreen for historical net worth
  useRegisterSubscreen(
    isOpen && Boolean(historicalViewDate),
    'historical_net_worth',
    historicalViewDate ? `Historical Net Worth (${formatDate(parseDate(historicalViewDate))})` : 'Historical Net Worth',
    () => setHistoricalViewDate(null),
    { parentScreenKey: 'net_worth' }
  );

  const presetDates = useMemo(() => {
    const now = new Date();
    const d1m = new Date(now.getTime() - 30 * 86400 * 1000);
    const d3m = new Date(now.getTime() - 91 * 86400 * 1000);
    const d6m = new Date(now.getTime() - 182 * 86400 * 1000);
    const d1y = new Date(now.getTime() - 365 * 86400 * 1000);
    const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    const dfy = new Date(fyYear, 3, 1);

    return [
      { label: '1 Month Ago', date: toInputDate(d1m) },
      { label: '3 Months Ago', date: toInputDate(d3m) },
      { label: '6 Months Ago', date: toInputDate(d6m) },
      { label: '1 Year Ago', date: toInputDate(d1y) },
      { label: `FY Start (1 Apr ${fyYear})`, date: toInputDate(dfy) },
    ];
  }, []);

  const mainScrollRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!isOpen) {
      setIsChartsReady(false);
      setHistoricalViewDate(null);
      return;
    }
    setHasOpenedOnce(true);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
    const rafId = requestAnimationFrame(() => {
      setIsChartsReady(true);
    });
    return () => cancelAnimationFrame(rafId);
  }, [isOpen]);

  // Quick navigation handler for interactive breakdown
  const handleNavigateSection = (sectionId: string) => {
    // Explicit reference navigation: clear any pending tool origin so user is not brought back to More Tools
    clearModalOpenedFromTools();
    setIsExtendedToolsOpen(false);

    switch (sectionId) {
      case 'bank':
      case 'accounts':
      case 'credit_card':
        setActiveTab('accounts');
        setSelectedAccountId(null);
        onClose();
        break;
      case 'stocks':
      case 'mf':
      case 'pf_bonds':
      case 'investments':
        setActiveTab('investments');
        onClose();
        break;
      case 'lent':
      case 'borrowed':
      case 'debts':
        setIsDebtsModalOpen(true);
        onClose();
        break;
      case 'loans':
      case 'liabilities':
        setIsLoansModalOpen(true);
        onClose();
        break;
      default:
        break;
    }
  };

  // Seamless drilldown navigation from Historical Net Worth directly to Accounts / Passbook
  const handleOpenHistoricalAccount = (accountId: string) => {
    clearModalOpenedFromTools();
    setIsExtendedToolsOpen(false);
    setActiveTab('accounts');
    setSelectedAccountId(accountId);
    onClose();
    showToast('Switched to Account Passbook', 'info');
  };

  // Seamless drilldown navigation from Historical Net Worth directly to Investment Holding
  const handleOpenHistoricalHolding = (holdingId: string) => {
    clearModalOpenedFromTools();
    setIsExtendedToolsOpen(false);
    setActiveTab('investments');
    setSelectedHoldingId(holdingId);
    onClose();
    showToast('Switched to Investment Portfolio', 'info');
  };

  // Seamless drilldown navigation to Debts
  const handleOpenHistoricalDebt = () => {
    clearModalOpenedFromTools();
    setIsExtendedToolsOpen(false);
    setIsDebtsModalOpen(true);
    onClose();
  };

  // Seamless drilldown navigation to Loans
  const handleOpenHistoricalLoan = () => {
    clearModalOpenedFromTools();
    setIsExtendedToolsOpen(false);
    setIsLoansModalOpen(true);
    onClose();
  };

  // ---------------------------------------------------------
  // 1. Current Real-Time Net Worth Calculation Components
  // Formula:
  // Net Worth = sum of all bank balances - Credit card dues + money lend - money borrowed + Investments - Loans
  // ---------------------------------------------------------

  // 1a. Bank & Liquid Cash Balances (gross sum across active bank/cash/wallet/demat accounts)
  const bankAccounts = useMemo(() => {
    return accounts.filter(
      (a) =>
        !a.isArchived &&
        !a.isSystemLoanAccount &&
        !a.isSystemDebtAccount &&
        (a.type === 'bank' || a.type === 'cash' || a.type === 'wallet' || a.type === 'demat')
    );
  }, [accounts]);

  const totalBankBalances = useMemo(() => {
    return bankAccounts.reduce((sum, a) => sum + (a.balance || 0), 0);
  }, [bankAccounts]);

  // 1b. Credit Card Dues (Credit cards with negative balance)
  const creditCardAccounts = useMemo(() => {
    return accounts.filter((a) => !a.isArchived && a.type === 'credit');
  }, [accounts]);

  const totalCreditCardDues = useMemo(() => {
    return creditCardAccounts.reduce((sum, a) => sum + (a.balance < 0 ? Math.abs(a.balance) : 0), 0);
  }, [creditCardAccounts]);

  // 1c. Money Lent (Active receivables from others)
  const netDebtContacts = useMemo(() =>
    mergeDebtLedgerContacts(debts, transactions, deriveGroupDebtOverviews(groupDebtInputs, debts)),
    [debts, transactions, groupDebtInputs]);
  const activeDebtsLent = useMemo(() => netDebtContacts
    .filter(({ summary }) => summary.netBalance > 0)
    .map(({ contact, summary }): Debt => ({ ...contact, type: 'lent', status: 'active', currentBalance: summary.netBalance })),
    [netDebtContacts]);

  const totalMoneyLent = useMemo(() => {
    return activeDebtsLent.reduce((sum, d) => sum + Math.max(0, d.currentBalance), 0);
  }, [activeDebtsLent]);

  // 1d. Money Borrowed (Active payables / IOUs owed to others)
  const activeDebtsBorrowed = useMemo(() => netDebtContacts
    .filter(({ summary }) => summary.netBalance < 0)
    .map(({ contact, summary }): Debt => ({ ...contact, type: 'borrowed', status: 'active', currentBalance: -summary.netBalance })),
    [netDebtContacts]);

  const totalMoneyBorrowed = useMemo(() => {
    return activeDebtsBorrowed.reduce((sum, d) => sum + Math.max(0, d.currentBalance), 0);
  }, [activeDebtsBorrowed]);

  // 1e. Investments (Stocks, Mutual Funds, PF, Bonds, SGB)
  const stockHoldings = useMemo(() => holdings.filter((h) => h.assetType === 'stock'), [holdings]);
  const mfHoldings = useMemo(() => holdings.filter((h) => h.assetType === 'mutual_fund'), [holdings]);
  const pfHoldings = useMemo(() => holdings.filter((h) => h.assetType === 'pf'), [holdings]);
  const bondHoldings = useMemo(
    () => holdings.filter((h) => h.assetType === 'bond' || h.assetType === 'sgb'),
    [holdings]
  );

  const stocksValuation = useMemo(() => {
    return stockHoldings.reduce((sum, h) => sum + h.quantity * getHoldingMarketPrice(h).price, 0);
  }, [stockHoldings, getHoldingMarketPrice]);

  const mfValuation = useMemo(() => {
    return mfHoldings.reduce((sum, h) => sum + h.quantity * getHoldingMarketPrice(h).price, 0);
  }, [mfHoldings, getHoldingMarketPrice]);

  const pfValuation = useMemo(() => {
    return pfHoldings.reduce((sum, h) => sum + h.quantity * getHoldingMarketPrice(h).price, 0);
  }, [pfHoldings, getHoldingMarketPrice]);

  const bondValuation = useMemo(() => {
    return bondHoldings.reduce((sum, h) => sum + h.quantity * getHoldingMarketPrice(h).price, 0);
  }, [bondHoldings, getHoldingMarketPrice]);

  const totalInvestments = stocksValuation + mfValuation + pfValuation + bondValuation;

  // 1f. Loans Liability (Outstanding principal remaining)
  const activeLoans = useMemo(() => loans.filter((l) => l.isActive), [loans]);

  const totalLoans = useMemo(() => {
    return activeLoans.reduce((sum, l) => {
      const loanAcc = accounts.find((a) => a.id === l.loanAccountId);
      const remaining = loanAcc ? Math.max(0, Math.abs(loanAcc.balance)) : l.totalAmount;
      return sum + remaining;
    }, 0);
  }, [activeLoans, accounts]);

  // Total Gross Assets & Total Liabilities
  const totalGrossAssets = totalBankBalances + totalMoneyLent + totalInvestments;
  const totalLiabilities = totalCreditCardDues + totalMoneyBorrowed + totalLoans;

  // Net Worth = Bank Balances - Credit Card Dues + Money Lent - Money Borrowed + Investments - Loans
  const netWorth = totalGrossAssets - totalLiabilities;

  // ---------------------------------------------------------
  // 2. Wealth Distribution Pie / Donut Data
  // ---------------------------------------------------------
  const assetDistributionData = useMemo(() => {
    const rawItems = [
      {
        id: 'bank',
        name: 'Bank & Liquid Cash',
        value: Math.max(0, totalBankBalances),
        color: '#3b82f6', // Blue
        icon: Landmark,
      },
      {
        id: 'stocks',
        name: 'Direct Stocks',
        value: Math.max(0, stocksValuation),
        color: '#8b5cf6', // Violet
        icon: TrendingUp,
      },
      {
        id: 'mf',
        name: 'Mutual Funds',
        value: Math.max(0, mfValuation),
        color: '#10b981', // Emerald
        icon: Coins,
      },
      {
        id: 'pf_bonds',
        name: 'PF & Sovereign Bonds',
        value: Math.max(0, pfValuation + bondValuation),
        color: '#f59e0b', // Amber
        icon: ShieldCheck,
      },
      {
        id: 'lent',
        name: 'Money Lent (Receivables)',
        value: Math.max(0, totalMoneyLent),
        color: '#06b6d4', // Cyan
        icon: HandCoins,
      },
    ];

    const totalVal = rawItems.reduce((acc, curr) => acc + curr.value, 0) || 1;
    return rawItems
      .filter((item) => item.value > 0)
      .map((item) => ({
        ...item,
        percentage: ((item.value / totalVal) * 100).toFixed(1),
      }));
  }, [totalBankBalances, stocksValuation, mfValuation, pfValuation, bondValuation, totalMoneyLent]);

  const assetsVsLiabilitiesData = useMemo(() => {
    const total = Math.max(1, totalGrossAssets + totalLiabilities);
    return [
      {
        id: 'assets',
        name: 'Gross Assets',
        value: Math.max(0, totalGrossAssets),
        color: '#10b981',
        icon: TrendingUp,
        percentage: ((Math.max(0, totalGrossAssets) / total) * 100).toFixed(1),
      },
      {
        id: 'liabilities',
        name: 'Total Liabilities',
        value: Math.max(0, totalLiabilities),
        color: '#ef4444',
        icon: TrendingDown,
        percentage: ((Math.max(0, totalLiabilities) / total) * 100).toFixed(1),
      },
    ];
  }, [totalGrossAssets, totalLiabilities]);

  const activePieData = pieMode === 'assets' ? assetDistributionData : assetsVsLiabilitiesData;

  // Pre-parse transaction timestamps and index debt transactions once to avoid O(accounts * transactions * 16) date parsing
  const { parsedTransactions, txsByDebtId, sortedHoldingTxsMap } = useMemo(() => {
    if (!isOpen) {
      return {
        parsedTransactions: [] as Array<{ tx: (typeof transactions)[number]; ts: number }>,
        txsByDebtId: new Map<string, Array<{ tx: (typeof transactions)[number]; ts: number }>>(),
        sortedHoldingTxsMap: new Map<string, Array<{ t: NonNullable<InvestmentHolding['transactions']>[number]; ts: number }>>(),
      };
    }

    const parsed = transactions.map((tx) => ({
      tx,
      ts: parseDate(tx.date).getTime(),
    }));

    const debtMap = new Map<string, Array<{ tx: (typeof transactions)[number]; ts: number }>>();
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (item.tx.debtId) {
        const list = debtMap.get(item.tx.debtId);
        if (list) list.push(item);
        else debtMap.set(item.tx.debtId, [item]);
      }
    }

    const holdingMap = new Map<string, Array<{ t: NonNullable<InvestmentHolding['transactions']>[number]; ts: number }>>();
    for (let i = 0; i < holdings.length; i++) {
      const h = holdings[i];
      const sorted = [...(h.transactions || [])]
        .map((t) => ({ t, ts: parseDate(t.date).getTime() }))
        .sort((a, b) => a.ts - b.ts);
      holdingMap.set(h.id, sorted);
    }

    return {
      parsedTransactions: parsed,
      txsByDebtId: debtMap,
      sortedHoldingTxsMap: holdingMap,
    };
  }, [isOpen, transactions, holdings]);

  // Compute historical Net Worth point at any timestamp in O(accounts + transactions + holdings + debts)
  const computeNetWorthAt = useCallback(
    (timestamp: number) => {
      let histBankBalance = 0;
      let histCreditDue = 0;
      const accountSnapshots: Array<{
        account: Account;
        balance: number;
        isOpen: boolean;
        openingDate: string;
      }> = [];

      const accountStateMap = new Map<string, { bal: number; openTime: number; isOpen: boolean }>();
      const accountListForState: Array<{ account: Account; openDateStr: string; openTime: number; isOpen: boolean }> = [];

      for (let i = 0; i < accounts.length; i++) {
        const acc = accounts[i];
        const openDateStr = acc.openingDate || acc.createdAt?.slice(0, 10) || '2000-01-01';
        const openTime = parseDate(openDateStr).getTime();
        const isOpenAtTs = timestamp >= openTime;
        accountListForState.push({ account: acc, openDateStr, openTime, isOpen: isOpenAtTs });
        if (isOpenAtTs) {
          accountStateMap.set(acc.id, {
            bal: acc.initialBalance || 0,
            openTime,
            isOpen: true,
          });
        }
      }

      for (let i = 0; i < parsedTransactions.length; i++) {
        const { tx, ts: txTime } = parsedTransactions[i];
        if (txTime > timestamp) continue;

        if (tx.isBalanceAdjustment) {
          if (tx.fromAccountId) {
            const st = accountStateMap.get(tx.fromAccountId);
            if (st && txTime >= st.openTime) {
              if (tx.type === 'income') st.bal += tx.amount;
              else st.bal -= tx.amount;
            }
          }
        } else if (tx.type === 'expense') {
          if (tx.fromAccountId) {
            const st = accountStateMap.get(tx.fromAccountId);
            if (st && txTime >= st.openTime) {
              st.bal -= tx.amount;
            }
          }
        } else if (tx.type === 'income') {
          const targetId = tx.fromAccountId || tx.toAccountId;
          if (targetId) {
            const st = accountStateMap.get(targetId);
            if (st && txTime >= st.openTime) {
              st.bal += tx.amount;
            }
          }
        } else if (tx.type === 'transfer') {
          if (tx.fromAccountId && tx.toAccountId !== tx.fromAccountId) {
            const fromSt = accountStateMap.get(tx.fromAccountId);
            if (fromSt && txTime >= fromSt.openTime) {
              fromSt.bal -= tx.amount;
            }
          }
          if (tx.toAccountId && tx.fromAccountId !== tx.toAccountId) {
            const toSt = accountStateMap.get(tx.toAccountId);
            if (toSt && txTime >= toSt.openTime) {
              toSt.bal += tx.amount;
            }
          }
        }
      }

      for (let i = 0; i < accountListForState.length; i++) {
        const { account: acc, openDateStr, isOpen: isOpenAtTs } = accountListForState[i];
        if (!isOpenAtTs) {
          accountSnapshots.push({
            account: acc,
            balance: 0,
            isOpen: false,
            openingDate: openDateStr,
          });
          continue;
        }
        const bal = accountStateMap.get(acc.id)?.bal ?? 0;
        accountSnapshots.push({
          account: acc,
          balance: bal,
          isOpen: true,
          openingDate: openDateStr,
        });

        if (!acc.isSystemLoanAccount && !acc.isSystemDebtAccount) {
          if (acc.type === 'credit') {
            if (bal < 0) {
              histCreditDue += Math.abs(bal);
            }
          } else if (
            acc.type === 'bank' ||
            acc.type === 'cash' ||
            acc.type === 'wallet' ||
            acc.type === 'demat'
          ) {
            histBankBalance += bal;
          }
        }
      }

      let histInvestments = 0;
      let histStocks = 0;
      let histMf = 0;
      let histPfBonds = 0;
      const investmentSnapshots: Array<{
        holding: InvestmentHolding;
        quantity: number;
        price: number;
        value: number;
      }> = [];

      const nowMs = Date.now();
      holdings.forEach((h: InvestmentHolding) => {
        let q = 0;
        let cost = 0;
        const liveCMP = getHoldingMarketPrice(h).price || h.currentPrice || h.averageBuyPrice;
        let lastPrice = liveCMP;

        const txs = sortedHoldingTxsMap.get(h.id) || [];

        for (let i = 0; i < txs.length; i++) {
          const { t, ts: tTime } = txs[i];
          if (tTime <= timestamp) {
            if (t.type === 'buy') {
              q += t.quantity;
              cost += t.totalAmount;
              if (t.price > 0) lastPrice = t.price;
            } else if (t.type === 'sell') {
              const avg = q > 0 ? cost / q : 0;
              q = Math.max(0, q - t.quantity);
              cost = Math.max(0, q * avg);
              if (t.price > 0) lastPrice = t.price;
            } else if (t.type === 'split' || t.type === 'bonus') {
              q += t.quantity;
            }
          }
        }

        let holdingVal = 0;
        let effectivePrice = lastPrice;
        if (q > 0) {
          if (timestamp >= nowMs) {
            holdingVal = q * liveCMP;
            effectivePrice = liveCMP;
          } else {
            const tFirst = txs[0] ? txs[0].ts : timestamp;
            const progress = Math.min(1, Math.max(0, (timestamp - tFirst) / (nowMs - tFirst || 1)));
            const interpPrice = lastPrice + (liveCMP - lastPrice) * progress;
            holdingVal = q * interpPrice;
            effectivePrice = interpPrice;
          }

          histInvestments += holdingVal;
          if (h.assetType === 'stock') {
            histStocks += holdingVal;
          } else if (h.assetType === 'mutual_fund') {
            histMf += holdingVal;
          } else {
            histPfBonds += holdingVal;
          }

          investmentSnapshots.push({
            holding: h,
            quantity: q,
            price: effectivePrice,
            value: holdingVal,
          });
        }
      });

      let histLent = 0;
      let histBorrowed = 0;
      const debtSnapshots: Array<{
        debt: Debt;
        balance: number;
        type: 'lent' | 'borrowed';
      }> = [];

      const historicalDebts: Debt[] = [];
      const historicalDebtTransactions: typeof transactions = [];
      debts.forEach(d => {
        const dCreated = parseDate(d.createdAt || '2020-01-01').getTime();
        const allContactTxs = txsByDebtId.get(d.id) || [];
        const visibleTransactions = allContactTxs.filter(({ ts }) => ts <= timestamp).map(({ tx }) => tx);
        if (visibleTransactions.length || (dCreated <= timestamp && (d.openingBalancePaise !== undefined || !allContactTxs.length))) {
          historicalDebts.push(d);
          historicalDebtTransactions.push(...visibleTransactions);
        }
      });
      const date = toInputDate(new Date(timestamp));
      const historicalOverviews = deriveGroupDebtOverviews(groupDebtInputs.map(input => ({
        ...input,
        expenses: input.expenses.filter(expense => expense.date <= date),
        settlements: input.settlements.filter(settlement => settlement.date <= date),
      })), historicalDebts);
      for (const { contact, summary } of mergeDebtLedgerContacts(historicalDebts, historicalDebtTransactions, historicalOverviews)) {
        const balance = Math.abs(summary.netBalance);
        if (!balance) continue;
        const type = summary.netBalance > 0 ? 'lent' : 'borrowed';
        if (type === 'lent') histLent += balance;
        else histBorrowed += balance;
        debtSnapshots.push({ debt: { ...contact, currentBalance: balance, type, status: 'active' }, balance, type });
      }

      let histLoans = 0;
      const loanSnapshots: Array<{
        loan: Loan;
        outstanding: number;
      }> = [];

      activeLoans.forEach((l) => {
        const lStart = parseDate(l.startDate || '2020-01-01').getTime();
        if (lStart <= timestamp) {
          const progress = Math.min(1, Math.max(0, (timestamp - lStart) / (nowMs - lStart || 1)));
          const loanAcc = accounts.find((a) => a.id === l.loanAccountId);
          const currentRemaining = loanAcc ? Math.abs(loanAcc.balance) : l.totalAmount;
          const estRemaining = l.totalAmount - (l.totalAmount - currentRemaining) * progress;
          histLoans += estRemaining;
          loanSnapshots.push({
            loan: l,
            outstanding: estRemaining,
          });
        }
      });

      const calcAssets = Math.round(histBankBalance + histLent + histInvestments);
      const calcLiabilities = Math.round(histCreditDue + histBorrowed + histLoans);
      const calcNetWorth = Math.round(histBankBalance + histLent + histInvestments - histCreditDue - histBorrowed - histLoans);

      return {
        assets: calcAssets,
        liabilities: calcLiabilities,
        netWorth: calcNetWorth,
        bankBalance: Math.round(histBankBalance),
        creditDue: Math.round(histCreditDue),
        lent: Math.round(histLent),
        borrowed: Math.round(histBorrowed),
        loans: Math.round(histLoans),
        investments: Math.round(histInvestments),
        stocksValuation: Math.round(histStocks),
        mfValuation: Math.round(histMf),
        pfBondValuation: Math.round(histPfBonds),
        accountSnapshots,
        investmentSnapshots,
        debtSnapshots,
        loanSnapshots,
      };
    },
    [
      accounts,
      parsedTransactions,
      txsByDebtId,
      sortedHoldingTxsMap,
      transactions,
      holdings,
      getHoldingMarketPrice,
      debts,
      groupDebtInputs,
      activeLoans,
    ]
  );

  // Full Snapshot Reconstruction for Historical Net Worth
  const historicalData = useMemo(() => {
    if (!historicalViewDate) return null;
    const targetDateObj = parseDate(historicalViewDate);
    const targetTs = targetDateObj.getTime();
    const hist = computeNetWorthAt(targetTs);

    const rawItems = [
      {
        id: 'bank',
        name: 'Bank & Liquid Cash',
        value: Math.max(0, hist.bankBalance),
        color: '#3b82f6',
        icon: Landmark,
      },
      {
        id: 'stocks',
        name: 'Direct Stocks',
        value: Math.max(0, hist.stocksValuation),
        color: '#8b5cf6',
        icon: TrendingUp,
      },
      {
        id: 'mf',
        name: 'Mutual Funds',
        value: Math.max(0, hist.mfValuation),
        color: '#10b981',
        icon: Coins,
      },
      {
        id: 'pf_bonds',
        name: 'PF & Sovereign Bonds',
        value: Math.max(0, hist.pfBondValuation),
        color: '#f59e0b',
        icon: ShieldCheck,
      },
      {
        id: 'lent',
        name: 'Money Lent (Receivables)',
        value: Math.max(0, hist.lent),
        color: '#06b6d4',
        icon: HandCoins,
      },
    ];

    const totalVal = rawItems.reduce((acc, curr) => acc + curr.value, 0) || 1;
    const assetDistribution = rawItems
      .filter((item) => item.value > 0)
      .map((item) => ({
        ...item,
        percentage: ((item.value / totalVal) * 100).toFixed(1),
      }));

    const total = Math.max(1, hist.assets + hist.liabilities);
    const assetsVsLiabilities = [
      {
        id: 'assets',
        name: 'Gross Assets',
        value: Math.max(0, hist.assets),
        color: '#10b981',
        icon: TrendingUp,
        percentage: ((Math.max(0, hist.assets) / total) * 100).toFixed(1),
      },
      {
        id: 'liabilities',
        name: 'Total Liabilities',
        value: Math.max(0, hist.liabilities),
        color: '#ef4444',
        icon: TrendingDown,
        percentage: ((Math.max(0, hist.liabilities) / total) * 100).toFixed(1),
      },
    ];

    // Trailing 6 months leading up to targetDate
    const timelinePoints: NetWorthGrowthPoint[] = [];
    for (let i = 5; i >= 0; i--) {
      const isTarget = i === 0;
      const ptDate = new Date(targetDateObj.getFullYear(), targetDateObj.getMonth() - i + 1, 0, 23, 59, 59);
      const ts = isTarget ? targetTs : ptDate.getTime();
      const st = isTarget ? hist : computeNetWorthAt(ts);
      const mName = ptDate.toLocaleDateString('en-IN', { month: 'short' });
      const yr = ptDate.getFullYear().toString().slice(-2);

      timelinePoints.push({
        label: isTarget ? targetDateObj.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : `${mName} '${yr}`,
        fullDate: isTarget ? `Snapshot: ${formatDate(targetDateObj)}` : ptDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
        netWorth: Math.round(st.netWorth),
        net_worth: Math.round(st.netWorth),
        assets: Math.round(st.assets),
        liabilities: Math.round(st.liabilities),
        growth: 0,
        growthPercent: 0,
        rawTime: ts,
      });
    }

    for (let i = 1; i < timelinePoints.length; i++) {
      const prev = timelinePoints[i - 1].netWorth;
      const curr = timelinePoints[i].netWorth;
      const diff = curr - prev;
      timelinePoints[i].growth = diff;
      timelinePoints[i].growthPercent = prev !== 0 ? (diff / Math.abs(prev)) * 100 : 0;
    }

    const diffFromLive = netWorth - hist.netWorth;
    const pctFromLive = hist.netWorth !== 0 ? (diffFromLive / Math.abs(hist.netWorth)) * 100 : 0;

    return {
      ...hist,
      targetDate: historicalViewDate,
      targetDateFormatted: formatDate(targetDateObj),
      assetDistribution,
      assetsVsLiabilities,
      timelinePoints,
      diffFromLive,
      pctFromLive,
    };
  }, [historicalViewDate, computeNetWorthAt, netWorth]);

  // Dedicated Monthly Timeline Data Generator for Net Worth Dossier & PDF Reports
  const getMonthlyReportTimelineData = useCallback(
    (monthsCount: number = 6): NetWorthGrowthPoint[] => {
      const now = new Date();
      const columns: NetWorthGrowthPoint[] = [];

      for (let i = monthsCount - 1; i >= 0; i--) {
        const targetDate = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59);
        const isCurrent = i === 0;
        const ts = isCurrent ? now.getTime() : targetDate.getTime();
        const monthName = targetDate.toLocaleDateString('en-IN', { month: 'short' });
        const yr = targetDate.getFullYear().toString().slice(-2);
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        columns.push({
          label: isCurrent ? 'Current' : `${monthName} '${yr}`,
          fullDate: isCurrent ? 'Current (Live)' : targetDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }

      for (let i = 0; i < columns.length; i++) {
        if (i === 0) {
          columns[i].growth = 0;
          columns[i].growthPercent = 0;
        } else {
          const prev = columns[i - 1].netWorth;
          const curr = columns[i].netWorth;
          const change = curr - prev;
          const pct = prev !== 0 ? (change / Math.abs(prev)) * 100 : 0;
          columns[i].growth = change;
          columns[i].growthPercent = pct;
        }
      }

      return columns;
    },
    [computeNetWorthAt, totalGrossAssets, totalLiabilities, netWorth]
  );

  // Earliest historical date calculation across all modules
  const earliestHistoricalTime = useMemo(() => {
    if (!hasOpenedOnce) return Date.now();
    const now = new Date();
    let earliest = now.getTime();

    for (let i = 0; i < parsedTransactions.length; i++) {
      const d = parsedTransactions[i].ts;
      if (d && d < earliest) earliest = d;
    }

    holdings.forEach((h) => {
      const pDate = parseDate(h.purchaseDate || h.openingDate || '').getTime();
      if (pDate && pDate < earliest) earliest = pDate;
      const sorted = sortedHoldingTxsMap.get(h.id) || [];
      for (let i = 0; i < sorted.length; i++) {
        const d = sorted[i].ts;
        if (d && d < earliest) earliest = d;
      }
    });

    debts.forEach((d) => {
      const cDate = parseDate(d.createdAt || '').getTime();
      if (cDate && cDate < earliest) earliest = cDate;
    });

    if (earliest >= now.getTime()) {
      earliest = now.getTime() - 3 * 365 * 86400 * 1000;
    }

    return earliest;
  }, [hasOpenedOnce, parsedTransactions, holdings, sortedHoldingTxsMap, debts]);

  // ---------------------------------------------------------
  // 3. Historical Net Worth Growth Timeline Computation
  // (Weeks, Months, Years, All Time for Bar Chart)
  // ---------------------------------------------------------
  const growthTimelineData = useMemo(() => {
    if (!hasOpenedOnce) return [];
    const now = new Date();
    const columns: NetWorthGrowthPoint[] = [];

    if (growthPeriod === 'week') {
      for (let i = 5; i >= 0; i--) {
        const isCurrent = i === 0;
        const ts = isCurrent ? now.getTime() : now.getTime() - i * 7 * 86400 * 1000;
        const d = new Date(ts);
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        const label = isCurrent ? 'Now' : `W-${i} (${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})`;
        const fullDate = isCurrent ? 'Current Week' : `Week ending ${formatDate(d)}`;

        columns.push({
          label,
          fullDate,
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }
    } else if (growthPeriod === 'month') {
      for (let i = 5; i >= 0; i--) {
        const targetDate = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59);
        const isCurrent = i === 0;
        const ts = isCurrent ? now.getTime() : targetDate.getTime();
        const monthName = targetDate.toLocaleDateString('en-IN', { month: 'short' });
        const yr = targetDate.getFullYear().toString().slice(-2);
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        columns.push({
          label: isCurrent ? 'Current' : `${monthName} '${yr}`,
          fullDate: isCurrent ? 'Current (Live)' : targetDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }
    } else if (growthPeriod === 'year') {
      for (let i = 4; i >= 0; i--) {
        const targetYear = now.getFullYear() - i;
        const isCurrent = i === 0;
        const ts = isCurrent ? now.getTime() : new Date(targetYear, 11, 31, 23, 59, 59).getTime();
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        columns.push({
          label: targetYear.toString(),
          fullDate: isCurrent ? `Year ${targetYear} (To Date)` : `Year ${targetYear}`,
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }
    } else {
      // 'all' time: 6 bars spanning from earliest historical date to today
      const startTime = earliestHistoricalTime;
      const totalSpan = now.getTime() - startTime;
      const tickCount = 6;
      const step = totalSpan > 0 ? totalSpan / Math.max(1, tickCount - 1) : 1;

      for (let i = 0; i < tickCount; i++) {
        const isCurrent = i === tickCount - 1;
        const ts = isCurrent ? now.getTime() : startTime + i * step;
        const d = new Date(ts);
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        const label = isCurrent ? 'Today' : d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
        const fullDate = isCurrent ? 'Today (Current)' : d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

        columns.push({
          label,
          fullDate,
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }
    }

    for (let i = 0; i < columns.length; i++) {
      if (i === 0) {
        columns[i].growth = 0;
        columns[i].growthPercent = 0;
      } else {
        const prev = columns[i - 1].netWorth;
        const curr = columns[i].netWorth;
        const change = curr - prev;
        const pct = prev !== 0 ? (change / Math.abs(prev)) * 100 : 0;
        columns[i].growth = change;
        columns[i].growthPercent = pct;
      }
    }

    return columns;
  }, [
    hasOpenedOnce,
    growthPeriod,
    totalGrossAssets,
    totalLiabilities,
    netWorth,
    computeNetWorthAt,
    earliestHistoricalTime,
  ]);

  // Line Chart Data Generator for Growth Trend Line Chart (Months, Years, All Time)
  const lineChartData = useMemo(() => {
    if (!hasOpenedOnce) return [];
    const now = new Date();
    const columns: NetWorthGrowthPoint[] = [];

    if (lineTimeline === 'month') {
      const tickCount = 12;
      for (let i = tickCount - 1; i >= 0; i--) {
        const isCurrent = i === 0;
        const targetDate = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59);
        const ts = isCurrent ? now.getTime() : targetDate.getTime();
        const monthName = targetDate.toLocaleDateString('en-IN', { month: 'short' });
        const yr = targetDate.getFullYear().toString().slice(-2);
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        columns.push({
          label: isCurrent ? 'Today' : `${monthName} '${yr}`,
          fullDate: isCurrent ? 'Today (Current)' : targetDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }
    } else if (lineTimeline === 'year') {
      const tickCount = 5;
      for (let i = tickCount - 1; i >= 0; i--) {
        const targetYear = now.getFullYear() - i;
        const isCurrent = i === 0;
        const ts = isCurrent ? now.getTime() : new Date(targetYear, 11, 31, 23, 59, 59).getTime();
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        columns.push({
          label: targetYear.toString(),
          fullDate: isCurrent ? `Year ${targetYear} (To Date)` : `Year ${targetYear}`,
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }
    } else {
      // 'all' time: 12 smooth ticks spanning from earliest historical date to today
      const startTime = earliestHistoricalTime;
      const totalSpan = now.getTime() - startTime;
      const tickCount = 12;
      const step = totalSpan > 0 ? totalSpan / Math.max(1, tickCount - 1) : 1;

      for (let i = 0; i < tickCount; i++) {
        const isCurrent = i === tickCount - 1;
        const ts = isCurrent ? now.getTime() : startTime + i * step;
        const d = new Date(ts);
        const st = isCurrent
          ? { assets: totalGrossAssets, liabilities: totalLiabilities, netWorth }
          : computeNetWorthAt(ts);

        const label = isCurrent ? 'Today' : d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
        const fullDate = isCurrent ? 'Today (Current)' : d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

        columns.push({
          label,
          fullDate,
          netWorth: Math.round(st.netWorth),
          net_worth: Math.round(st.netWorth),
          assets: Math.round(st.assets),
          liabilities: Math.round(st.liabilities),
          growth: 0,
          growthPercent: 0,
          rawTime: ts,
        });
      }
    }

    return columns;
  }, [hasOpenedOnce, lineTimeline, totalGrossAssets, totalLiabilities, netWorth, computeNetWorthAt, earliestHistoricalTime]);


  // Growth summary statistics over selected timeline
  const growthStats = useMemo(() => {
    if (growthTimelineData.length < 2) return null;
    const startPoint = growthTimelineData[0];
    const endPoint = growthTimelineData[growthTimelineData.length - 1];
    const netChange = endPoint.netWorth - startPoint.netWorth;
    const percentChange =
      startPoint.netWorth !== 0 ? (netChange / Math.abs(startPoint.netWorth)) * 100 : 0;

    let peak = -Infinity;
    growthTimelineData.forEach((pt) => {
      if (pt.netWorth > peak) peak = pt.netWorth;
    });

    return {
      startNetWorth: startPoint.netWorth,
      currentNetWorth: endPoint.netWorth,
      netChange,
      percentChange,
      peakNetWorth: peak,
    };
  }, [growthTimelineData]);

  const buildExportData = (timestamp?: number): NetWorthExportData => {
    const monthlyTimeline = getMonthlyReportTimelineData(6);
    if (timestamp !== undefined) {
      const hist = computeNetWorthAt(timestamp);
      return {
        userProfile,
        netWorth: hist.netWorth,
        totalGrossAssets: hist.assets,
        totalLiabilities: hist.liabilities,
        totalBankBalances: hist.bankBalance,
        totalCreditCardDues: hist.creditDue,
        totalMoneyLent: hist.lent,
        totalMoneyBorrowed: hist.borrowed,
        totalInvestments: hist.investments,
        totalLoans: hist.loans,
        bankAccounts: hist.accountSnapshots
          .filter((s) => s.isOpen && !s.account.isSystemLoanAccount && !s.account.isSystemDebtAccount && s.account.type !== 'credit')
          .map((s) => ({ ...s.account, balance: s.balance })),
        creditCardAccounts: hist.accountSnapshots
          .filter((s) => s.isOpen && s.account.type === 'credit')
          .map((s) => ({ ...s.account, balance: s.balance })),
        activeDebtsLent: hist.debtSnapshots.filter((d) => d.type === 'lent').map((d) => d.debt),
        activeDebtsBorrowed: hist.debtSnapshots.filter((d) => d.type === 'borrowed').map((d) => d.debt),
        stockHoldings: hist.investmentSnapshots
          .filter((i) => i.holding.assetType === 'stock')
          .map((i) => ({ holding: { ...i.holding, quantity: i.quantity }, cmp: i.price, currentVal: i.value })),
        mfHoldings: hist.investmentSnapshots
          .filter((i) => i.holding.assetType === 'mutual_fund')
          .map((i) => ({ holding: { ...i.holding, quantity: i.quantity }, cmp: i.price, currentVal: i.value })),
        pfHoldings: hist.investmentSnapshots
          .filter((i) => i.holding.assetType === 'pf')
          .map((i) => ({ holding: { ...i.holding, quantity: i.quantity }, cmp: i.price, currentVal: i.value })),
        bondHoldings: hist.investmentSnapshots
          .filter((i) => i.holding.assetType === 'bond' || i.holding.assetType === 'sgb')
          .map((i) => ({ holding: { ...i.holding, quantity: i.quantity }, cmp: i.price, currentVal: i.value })),
        activeLoans: hist.loanSnapshots.map((l) => ({ loan: l.loan, remaining: l.outstanding })),
        distributionData: [
          { name: 'Bank & Liquid Cash', value: Math.max(0, hist.bankBalance), color: '#3b82f6', percentage: ((Math.max(0, hist.bankBalance) / (hist.assets || 1)) * 100).toFixed(1) },
          { name: 'Direct Stocks', value: Math.max(0, hist.stocksValuation), color: '#8b5cf6', percentage: ((Math.max(0, hist.stocksValuation) / (hist.assets || 1)) * 100).toFixed(1) },
          { name: 'Mutual Funds', value: Math.max(0, hist.mfValuation), color: '#10b981', percentage: ((Math.max(0, hist.mfValuation) / (hist.assets || 1)) * 100).toFixed(1) },
          { name: 'PF & Sovereign Bonds', value: Math.max(0, hist.pfBondValuation), color: '#f59e0b', percentage: ((Math.max(0, hist.pfBondValuation) / (hist.assets || 1)) * 100).toFixed(1) },
          { name: 'Money Lent', value: Math.max(0, hist.lent), color: '#06b6d4', percentage: ((Math.max(0, hist.lent) / (hist.assets || 1)) * 100).toFixed(1) },
        ].filter((d) => d.value > 0),
        timelinePeriod: 'month',
        growthTimelineData: monthlyTimeline,
      };
    }
    return {
      userProfile,
      netWorth,
      totalGrossAssets,
      totalLiabilities,
      totalBankBalances,
      totalCreditCardDues,
      totalMoneyLent,
      totalMoneyBorrowed,
      totalInvestments,
      totalLoans,
      bankAccounts,
      creditCardAccounts,
      activeDebtsLent,
      activeDebtsBorrowed,
      stockHoldings: stockHoldings.map((h) => ({
        holding: h,
        cmp: getHoldingMarketPrice(h).price,
        currentVal: h.quantity * getHoldingMarketPrice(h).price,
      })),
      mfHoldings: mfHoldings.map((h) => ({
        holding: h,
        cmp: getHoldingMarketPrice(h).price,
        currentVal: h.quantity * getHoldingMarketPrice(h).price,
      })),
      pfHoldings: pfHoldings.map((h) => ({
        holding: h,
        cmp: getHoldingMarketPrice(h).price,
        currentVal: h.quantity * getHoldingMarketPrice(h).price,
      })),
      bondHoldings: bondHoldings.map((h) => ({
        holding: h,
        cmp: getHoldingMarketPrice(h).price,
        currentVal: h.quantity * getHoldingMarketPrice(h).price,
      })),
      activeLoans: activeLoans.map((l) => {
        const acc = accounts.find((a) => a.id === l.loanAccountId);
        const remaining = acc ? Math.max(0, Math.abs(acc.balance)) : l.totalAmount;
        return { loan: l, remaining };
      }),
      distributionData: assetDistributionData,
      timelinePeriod: 'month',
      growthTimelineData: monthlyTimeline,
    };
  };

  // Open In-App Native HTML Report Viewer & Crisp PDF
  const handleOpenHtmlViewer = () => {
    try {
      const exportData = buildExportData();
      const html = generateNetWorthHTML(exportData);
      const dateStr = toInputDate(new Date());
      openHtmlReportViewer({
        htmlContent: html,
        title: 'Net Worth Balance Sheet & Solvency Statement',
        fileName: `FinSyncJi_Net_Worth_${dateStr}.pdf`,
        badge: 'Executive Balance Sheet',
        subtitle: `Total Assets: ${formatINR(totalGrossAssets)} · Liabilities: ${formatINR(totalLiabilities)} · Net Worth: ${formatINR(netWorth)}`,
        reportType: 'net_worth',
      });
    } catch (e) {
      console.error('Error generating HTML report view', e);
      showToast('Failed to open HTML report view', 'error');
    }
  };

  // Handle Export PDF (Accounts for Monthly Progression instead of weeks)
  const handleExportPDF = async () => {
    setIsExporting(true);
    try {
      const exportData = buildExportData();
      await exportNetWorthPDF(exportData, (msg, type) => showToast(msg, type));
    } catch (err) {
      console.error('Export error', err);
      showToast('Failed to generate PDF. Downloading HTML fallback...', 'error');
      handleDownloadHTML();
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadHTML = async () => {
    try {
      const exportData = buildExportData();
      const result = await downloadNetWorthHTML(exportData);
      if (result.success) showToast('HTML Dossier export completed.', 'success');
    } catch (e) {
      showToast('Failed to download dossier.', 'error');
    }
  };

  if (!isOpen && embedded) return null;

  // -------------------------------------------------------------
  // HISTORICAL NET WORTH SCREEN (Snapshot on exact past date)
  // -------------------------------------------------------------
  if (historicalViewDate && historicalData) {
    return (
      <div className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col w-full h-full overflow-hidden animate-in fade-in duration-200">
        {/* Fullscreen Sticky Top Header */}
        <header className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-2.5 sm:py-3.5 pt-safe flex items-center justify-between gap-3 shadow-2xs z-20">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setHistoricalViewDate(null)}
              className="p-1.5 sm:p-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer mr-0.5 flex items-center gap-1.5 font-bold text-xs"
              title="Return to Live Net Worth"
            >
              <ArrowLeft className="w-5 h-5" />
              <span className="hidden sm:inline">Live Net Worth</span>
            </button>
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 flex items-center justify-center shrink-0">
              <History className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
                  Historical Net Worth
                </h1>
                <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-800 shrink-0">
                  {historicalData.targetDateFormatted}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate hidden sm:block">
                Exact balance sheet snapshot on {historicalData.targetDateFormatted}
              </p>
            </div>
          </div>

          {/* Quick Date Switcher in Header */}
          <div className="flex items-center gap-2">
            <input
              type="date"
              max={toInputDate(new Date())}
              value={historicalViewDate}
              onChange={(e) => {
                if (e.target.value) setHistoricalViewDate(e.target.value);
              }}
              className="px-2.5 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-white shadow-2xs"
            />
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 sm:p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {/* Quick Presets Subheader Bar */}
        <div className="px-4 sm:px-6 py-2 bg-indigo-50/70 dark:bg-indigo-950/40 border-b border-indigo-100 dark:border-indigo-900/50 flex items-center justify-between gap-2 overflow-x-auto text-xs shrink-0">
          <div className="flex items-center gap-1.5 shrink-0 font-medium text-slate-600 dark:text-slate-300">
            <Clock className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Quick Jump:</span>
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
            {presetDates.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setHistoricalViewDate(p.date)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all shrink-0 cursor-pointer ${
                  historicalViewDate === p.date
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-indigo-200/60 dark:border-indigo-800/60 hover:bg-indigo-100 dark:hover:bg-indigo-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setHistoricalViewDate(null)}
            className="ml-auto text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
          >
            ← Return to Live
          </button>
        </div>

        {/* Historical Body */}
        <main className="flex-1 overflow-y-auto p-3.5 sm:p-6 lg:p-8 pb-safe pb-24">
          <div className="max-w-5xl mx-auto w-full space-y-5 sm:space-y-6">
            {/* HERO HISTORICAL NET WORTH CARD */}
            <div className="p-5 sm:p-7 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm relative overflow-hidden">
              <div className="absolute -right-12 -bottom-12 w-56 h-56 rounded-full bg-indigo-500/20 blur-3xl pointer-events-none" />
              <div className="absolute -left-12 -top-12 w-56 h-56 rounded-full bg-emerald-500/10 blur-3xl pointer-events-none" />

              <div className="relative z-10 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                      Historical Balance Sheet
                    </span>
                    <span className="text-xs text-slate-600 dark:text-slate-300 font-medium">
                      · As of {historicalData.targetDateFormatted}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const exportData = buildExportData(parseDate(historicalViewDate).getTime());
                        const html = generateNetWorthHTML(exportData);
                        openHtmlReportViewer({
                          htmlContent: html,
                          title: `Historical Net Worth (${historicalData.targetDateFormatted})`,
                          fileName: `historical-net-worth-${historicalViewDate}.pdf`,
                          badge: 'Historical Snapshot',
                          subtitle: `Snapshot as of ${historicalData.targetDateFormatted} · Assets: ${formatINR(historicalData.assets)} · Liabilities: ${formatINR(historicalData.liabilities)}`,
                          reportType: 'net_worth',
                        });
                      }}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 active:scale-95 rounded-xl shadow-xs transition-all cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>HTML View</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const exportData = buildExportData(parseDate(historicalViewDate).getTime());
                          await exportNetWorthPDF(exportData, (msg, type) => showToast(msg, type));
                        } catch (e) {
                          showToast('PDF download failed. Opening HTML dossier...', 'error');
                        }
                      }}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-white/10 hover:bg-indigo-100 dark:hover:bg-white/20 active:scale-95 rounded-xl border border-indigo-200 dark:border-white/20 transition-all cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>PDF Print</span>
                    </button>
                  </div>
                </div>

                {/* Net Worth Headline Display */}
                <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
                  <div className="text-3xl sm:text-5xl font-extrabold tracking-tight tabular-nums text-slate-900 dark:text-white">
                    {formatINR(historicalData.netWorth, true)}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-lg ${
                        historicalData.netWorth >= 0
                          ? 'bg-emerald-500/15 text-emerald-900 dark:text-emerald-300 border border-emerald-500/30 font-extrabold'
                          : 'bg-rose-500/15 text-rose-900 dark:text-rose-300 border border-rose-500/30 font-extrabold'
                      }`}
                    >
                      {historicalData.netWorth >= 0 ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                      {historicalData.netWorth >= 0 ? 'Positive Wealth' : 'Net Liability'}
                    </span>

                    {/* Comparison to Today */}
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-white/10 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-white/10">
                      {historicalData.diffFromLive !== 0 ? (
                        <>
                          {historicalData.diffFromLive > 0 ? '+' : ''}{formatINR(historicalData.diffFromLive)} ({historicalData.pctFromLive > 0 ? '+' : ''}{historicalData.pctFromLive.toFixed(1)}%) vs today
                        </>
                      ) : (
                        'Same as today'
                      )}
                    </span>
                  </div>
                </div>

                {/* Wealth Components Breakdown Bar */}
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-2.5 flex items-center justify-between">
                    <span className="font-extrabold text-slate-900 dark:text-slate-300">Components on {historicalData.targetDateFormatted}</span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-2.5">
                    {/* Bank */}
                    <button
                      type="button"
                      onClick={() => {
                        setHistoricalComponentTab('accounts');
                        document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 border border-slate-200 dark:border-white/10 text-left transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-1 text-blue-600 dark:text-blue-400 text-[11px] font-bold">
                        <Landmark className="w-3.5 h-3.5" />
                        <span>+ Bank & Cash</span>
                      </div>
                      <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white mt-1.5 truncate">
                        {formatINR(historicalData.bankBalance, false)}
                      </div>
                    </button>
                    {/* CC Dues */}
                    <button
                      type="button"
                      onClick={() => {
                        setHistoricalComponentTab('accounts');
                        document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 border border-slate-200 dark:border-white/10 text-left transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-1 text-rose-600 dark:text-rose-400 text-[11px] font-bold">
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>− CC Dues</span>
                      </div>
                      <div className="text-sm font-extrabold tabular-nums text-rose-600 dark:text-rose-300 mt-1.5 truncate">
                        {formatINR(historicalData.creditDue, false)}
                      </div>
                    </button>
                    {/* Lent */}
                    <button
                      type="button"
                      onClick={() => {
                        setHistoricalComponentTab('debts');
                        document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 border border-slate-200 dark:border-white/10 text-left transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-1 text-cyan-600 dark:text-cyan-400 text-[11px] font-bold">
                        <HandCoins className="w-3.5 h-3.5" />
                        <span>+ Lent</span>
                      </div>
                      <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white mt-1.5 truncate">
                        {formatINR(historicalData.lent, false)}
                      </div>
                    </button>
                    {/* Borrowed */}
                    <button
                      type="button"
                      onClick={() => {
                        setHistoricalComponentTab('debts');
                        document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 border border-slate-200 dark:border-white/10 text-left transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-1 text-amber-600 dark:text-amber-400 text-[11px] font-bold">
                        <Coins className="w-3.5 h-3.5" />
                        <span>− Borrowed</span>
                      </div>
                      <div className="text-sm font-extrabold tabular-nums text-amber-600 dark:text-amber-300 mt-1.5 truncate">
                        {formatINR(historicalData.borrowed, false)}
                      </div>
                    </button>
                    {/* Investments */}
                    <button
                      type="button"
                      onClick={() => {
                        setHistoricalComponentTab('investments');
                        document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 border border-slate-200 dark:border-white/10 text-left transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold">
                        <TrendingUp className="w-3.5 h-3.5" />
                        <span>+ Investments</span>
                      </div>
                      <div className="text-sm font-extrabold tabular-nums text-emerald-600 dark:text-white mt-1.5 truncate">
                        {formatINR(historicalData.investments, false)}
                      </div>
                    </button>
                    {/* Loans */}
                    <button
                      type="button"
                      onClick={() => {
                        setHistoricalComponentTab('loans');
                        document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 active:scale-95 border border-slate-200 dark:border-white/10 text-left transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-1 text-indigo-600 dark:text-indigo-400 text-[11px] font-bold">
                        <Calculator className="w-3.5 h-3.5" />
                        <span>− Loans</span>
                      </div>
                      <div className="text-sm font-extrabold tabular-nums text-indigo-600 dark:text-indigo-300 mt-1.5 truncate">
                        {formatINR(historicalData.loans, false)}
                      </div>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* 3 SUMMARY METRIC CARDS */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 sm:gap-4">
              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500 uppercase">Gross Assets on Date</span>
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums mt-2">
                  {formatINR(historicalData.assets)}
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">Bank + Investments + Money Lent</p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500 uppercase">Total Liabilities on Date</span>
                  <div className="w-7 h-7 rounded-lg bg-rose-500/10 text-rose-600 flex items-center justify-center">
                    <TrendingDown className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tabular-nums mt-2">
                  {formatINR(historicalData.liabilities)}
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">Credit Dues + Borrowed + Loan Balance</p>
              </div>

              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-500 uppercase">Solvency Ratio</span>
                  <div className="w-7 h-7 rounded-lg bg-indigo-500/10 text-indigo-600 flex items-center justify-center">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl sm:text-2xl font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums mt-2">
                  {historicalData.assets > 0 ? `${((historicalData.liabilities / historicalData.assets) * 100).toFixed(1)}%` : 'N/A'}
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">Liabilities to Asset Burden</p>
              </div>
            </div>

            {/* ASSET ALLOCATION DONUT & TRAJECTORY GRAPH */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
              {/* Asset Allocation Pie */}
              <div className="p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xs space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                    <PieChartIcon className="w-4 h-4 text-emerald-500" />
                    <span>Asset Allocation ({historicalData.targetDateFormatted})</span>
                  </h3>
                </div>

                <div className="h-56 w-full">
                  {isOpen && isChartsReady && (
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={historicalData.assetDistribution}
                          cx="50%"
                          cy="50%"
                          innerRadius={55}
                          outerRadius={80}
                          paddingAngle={historicalData.assetDistribution.length > 1 ? 3 : 0}
                          dataKey="value"
                        >
                          {historicalData.assetDistribution.map((entry, idx) => (
                            <Cell key={`cell-${idx}`} fill={entry.color} stroke="#ffffff" strokeWidth={historicalData.assetDistribution.length > 1 ? 1 : 0} />
                          ))}
                        </Pie>
                        <Tooltip trigger="click"
                          wrapperStyle={chartTooltipWrapperStyle}
                          content={({ active, payload, coordinate }) => {
                            if (active && payload && payload.length) {
                              const d = payload[0].payload;
                              return (
                                <ChartTooltipSurface coordinate={coordinate}>
                                  <p className="font-bold">{d.name}</p>
                                  <p className="tabular-nums">{formatINR(d.value)} ({d.percentage}%)</p>
                                </ChartTooltipSurface>
                              );
                            }
                            return null;
                          }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  )}
                </div>

                <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {historicalData.assetDistribution.map((item) => (
                    <div key={item.id} className="flex items-center justify-between text-xs py-1">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                        <span className="text-slate-700 dark:text-slate-300 font-medium">{item.name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 dark:text-white tabular-nums">{formatINR(item.value)}</span>
                        <span className="text-slate-400 font-semibold">{item.percentage}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Trailing Progress Trajectory Chart */}
              <div className="p-5 sm:p-6 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xs space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                    <Activity className="w-4 h-4 text-indigo-500" />
                    <span>Trailing Progression (Leading to Date)</span>
                  </h3>
                </div>

                <div className="h-56 w-full">
                  {isOpen && isChartsReady && (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={historicalData.timelinePoints} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}>
                        <defs>
                          <linearGradient id="histGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#6366f1" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" opacity={0.5} />
                        <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#64748b' }} />
                        <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: '#94a3b8' }} tickFormatter={(v) => formatCompactINR(v)} />
                        <Tooltip trigger="click"
                          wrapperStyle={chartTooltipWrapperStyle}
                          content={({ active, payload, coordinate }) => {
                            if (active && payload && payload.length) {
                              const d = payload[0].payload;
                              return (
                                <ChartTooltipSurface coordinate={coordinate}>
                                  <p className="font-bold">{d.fullDate}</p>
                                  <p className="tabular-nums font-bold">Net worth: {formatINR(d.netWorth)}</p>
                                  <p className="tabular-nums">Assets: {formatINR(d.assets)}</p>
                                  <p className="tabular-nums">Liabilities: {formatINR(d.liabilities)}</p>
                                </ChartTooltipSurface>
                              );
                            }
                            return null;
                          }}
                        />
                        <Area type="monotone" dataKey="netWorth" stroke="#6366f1" strokeWidth={2.5} fill="url(#histGrad)" dot={{ r: 3, fill: '#6366f1' }} />
                      </AreaChart>
                    </ResponsiveContainer>
                  )}
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/50 text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2">
                  <Info className="w-4 h-4 text-indigo-500 shrink-0" />
                  <span>Showing wealth trend across the 6 periods culminating on {historicalData.targetDateFormatted}.</span>
                </div>
              </div>
            </div>

            {/* 5 SUMMARY COMPONENT CARDS */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Component Summary ({historicalData.targetDateFormatted})
                </h3>
                <span className="text-[11px] text-slate-400">
                  Tap card to filter detailed ledger below
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {/* 1. Bank Balances */}
                <button
                  type="button"
                  onClick={() => {
                    setHistoricalComponentTab('accounts');
                    document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border text-left transition-all cursor-pointer ${
                    historicalComponentTab === 'accounts'
                      ? 'border-blue-500 ring-2 ring-blue-500/20 shadow-md'
                      : 'border-slate-200/80 dark:border-slate-800 hover:border-blue-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-blue-500/10 text-blue-600 flex items-center justify-center">
                      <Landmark className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-blue-600 bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 rounded-full border border-blue-200 dark:border-blue-800">
                      {historicalData.accountSnapshots.filter((a) => a.isOpen && a.account.type !== 'credit' && !a.account.isSystemLoanAccount && !a.account.isSystemDebtAccount).length} Active Accounts
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-2">Bank & Liquid Cash</h4>
                  <div className="text-base font-extrabold text-blue-600 dark:text-blue-400 tabular-nums">
                    {formatINR(historicalData.bankBalance, false)}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1">
                    <span>View all bank accounts</span>
                    <ChevronRight className="w-3 h-3 text-blue-500" />
                  </p>
                </button>

                {/* 2. Investments */}
                <button
                  type="button"
                  onClick={() => {
                    setHistoricalComponentTab('investments');
                    document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border text-left transition-all cursor-pointer ${
                    historicalComponentTab === 'investments'
                      ? 'border-emerald-500 ring-2 ring-emerald-500/20 shadow-md'
                      : 'border-slate-200/80 dark:border-slate-800 hover:border-emerald-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                      <TrendingUp className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">
                      {historicalData.investmentSnapshots.length} Positions
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-2">Investments Portfolio</h4>
                  <div className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {formatINR(historicalData.investments, false)}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1">
                    <span>Stocks: {formatINR(historicalData.stocksValuation, false)} · MFs: {formatINR(historicalData.mfValuation, false)}</span>
                  </p>
                </button>

                {/* 3. Debts */}
                <button
                  type="button"
                  onClick={() => {
                    setHistoricalComponentTab('debts');
                    document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border text-left transition-all cursor-pointer ${
                    historicalComponentTab === 'debts'
                      ? 'border-cyan-500 ring-2 ring-cyan-500/20 shadow-md'
                      : 'border-slate-200/80 dark:border-slate-800 hover:border-cyan-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-cyan-500/10 text-cyan-600 flex items-center justify-center">
                      <HandCoins className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-cyan-600 bg-cyan-50 dark:bg-cyan-950/60 px-2 py-0.5 rounded-full border border-cyan-200 dark:border-cyan-800">
                      {historicalData.debtSnapshots.length} IOUs
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-2">Debts & Receivables</h4>
                  <div className="text-base font-extrabold text-cyan-600 dark:text-cyan-400 tabular-nums">
                    {formatINR(historicalData.lent - historicalData.borrowed, false)}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1">
                    <span>Lent: {formatINR(historicalData.lent, false)} · Borrowed: {formatINR(historicalData.borrowed, false)}</span>
                  </p>
                </button>

                {/* 4. Credit Cards */}
                <button
                  type="button"
                  onClick={() => {
                    setHistoricalComponentTab('accounts');
                    document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border text-left transition-all cursor-pointer ${
                    historicalComponentTab === 'accounts'
                      ? 'border-rose-500 ring-2 ring-rose-500/20 shadow-md'
                      : 'border-slate-200/80 dark:border-slate-800 hover:border-rose-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-rose-500/10 text-rose-600 flex items-center justify-center">
                      <CreditCard className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-rose-600 bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 rounded-full border border-rose-200 dark:border-rose-800">
                      Cards
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-2">Credit Card Outstanding</h4>
                  <div className="text-base font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                    {formatINR(historicalData.creditDue, false)}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1">
                    <span>View credit cards in account list</span>
                  </p>
                </button>

                {/* 5. Loans */}
                <button
                  type="button"
                  onClick={() => {
                    setHistoricalComponentTab('loans');
                    document.getElementById('historical-components-section')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border text-left transition-all cursor-pointer ${
                    historicalComponentTab === 'loans'
                      ? 'border-indigo-500 ring-2 ring-indigo-500/20 shadow-md'
                      : 'border-slate-200/80 dark:border-slate-800 hover:border-indigo-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-indigo-500/10 text-indigo-600 flex items-center justify-center">
                      <Calculator className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-800">
                      {historicalData.loanSnapshots.length} Active
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-2">Loans & EMIs Outstanding</h4>
                  <div className="text-base font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums">
                    {formatINR(historicalData.loans, false)}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1">
                    <span>View loan amortizations</span>
                  </p>
                </button>
              </div>
            </div>

            {/* FULL INTERACTIVE COMPONENTS OF HISTORICAL DATA SECTION */}
            <div id="historical-components-section" className="space-y-4 pt-2">
              <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-indigo-500" />
                      <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                        Components of Historical Data
                      </h3>
                      <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-800">
                        {historicalData.targetDateFormatted}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Exact itemized breakdown on {historicalData.targetDateFormatted}. Select any item to jump directly to its live passbook or holding view.
                    </p>
                  </div>

                  {/* Search / Filter Input */}
                  <div className="relative min-w-[200px] max-w-xs w-full sm:w-auto">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={componentSearchQuery}
                      onChange={(e) => setComponentSearchQuery(e.target.value)}
                      placeholder="Filter accounts or symbols..."
                      className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-2xs"
                    />
                    {componentSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setComponentSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Component Tabs Bar */}
                <div className="flex items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-xl overflow-x-auto">
                  <button
                    type="button"
                    onClick={() => setHistoricalComponentTab('accounts')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all shrink-0 cursor-pointer ${
                      historicalComponentTab === 'accounts'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Landmark className="w-3.5 h-3.5 text-blue-500" />
                    <span>Banks & Wallets ({historicalData.accountSnapshots.filter((a) => !a.account.isSystemLoanAccount && !a.account.isSystemDebtAccount).length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setHistoricalComponentTab('investments')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all shrink-0 cursor-pointer ${
                      historicalComponentTab === 'investments'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                    <span>Investments ({historicalData.investmentSnapshots.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setHistoricalComponentTab('debts')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all shrink-0 cursor-pointer ${
                      historicalComponentTab === 'debts'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <HandCoins className="w-3.5 h-3.5 text-cyan-500" />
                    <span>Debts & Lent ({historicalData.debtSnapshots.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setHistoricalComponentTab('loans')}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all shrink-0 cursor-pointer ${
                      historicalComponentTab === 'loans'
                        ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Calculator className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Active Loans ({historicalData.loanSnapshots.length})</span>
                  </button>
                </div>

                {/* TAB 1: BANK & CASH ACCOUNTS */}
                {historicalComponentTab === 'accounts' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {historicalData.accountSnapshots
                        .filter((s) => !s.account.isSystemLoanAccount && !s.account.isSystemDebtAccount)
                        .filter((s) => {
                          if (!componentSearchQuery.trim()) return true;
                          const q = componentSearchQuery.toLowerCase();
                          return (
                            s.account.name.toLowerCase().includes(q) ||
                            (s.account.accountNumber && s.account.accountNumber.toLowerCase().includes(q)) ||
                            s.account.type.toLowerCase().includes(q)
                          );
                        })
                        .sort((a, b) => {
                          // Active accounts first, then by balance descending
                          if (a.isOpen && !b.isOpen) return -1;
                          if (!a.isOpen && b.isOpen) return 1;
                          return Math.abs(b.balance) - Math.abs(a.balance);
                        })
                        .map((item) => {
                          const isCredit = item.account.type === 'credit';
                          const isOpened = item.isOpen;
                          return (
                            <div
                              key={item.account.id}
                              className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border transition-all ${
                                isOpened
                                  ? 'border-slate-200/90 dark:border-slate-800 shadow-2xs hover:border-indigo-300 dark:hover:border-indigo-700'
                                  : 'border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 opacity-70'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0">
                                  <div
                                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-2xs"
                                    style={{ backgroundColor: item.account.color || '#3b82f6', color: '#ffffff' }}
                                  >
                                    {item.account.customLogoUrl ? (
                                      <img src={item.account.customLogoUrl} alt={item.account.name} className="w-full h-full object-cover rounded-xl" />
                                    ) : (
                                      <IconRenderer name={item.account.icon || 'Landmark'} className="w-5 h-5" />
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                      {item.account.name}
                                    </h4>
                                    <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 capitalize">
                                        {item.account.type}
                                      </span>
                                      {item.account.accountNumber && (
                                        <span className="text-[10px] font-mono text-slate-400">
                                          •••• {item.account.accountNumber}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {/* Status Badge */}
                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 border ${
                                    isOpened
                                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
                                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
                                  }`}
                                >
                                  {isOpened ? 'Active on Date' : 'Not Yet Opened'}
                                </span>
                              </div>

                              {/* Balance & Opening Date Breakdown */}
                              <div className="mt-3.5 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2">
                                <div>
                                  <span className="text-[11px] text-slate-400 block font-medium">
                                    {isCredit ? 'Card Due on Date' : 'Balance on Date'}
                                  </span>
                                  <span
                                    className={`text-base font-extrabold tabular-nums block ${
                                      !isOpened
                                        ? 'text-slate-400'
                                        : isCredit
                                        ? item.balance < 0
                                          ? 'text-rose-600 dark:text-rose-400'
                                          : 'text-emerald-600 dark:text-emerald-400'
                                        : item.balance >= 0
                                        ? 'text-slate-900 dark:text-white'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }`}
                                  >
                                    {formatINR(isCredit ? Math.abs(item.balance) : item.balance, true)}
                                  </span>
                                </div>

                                <div className="text-right">
                                  <span className="text-[10px] text-slate-400 block">
                                    Opened: {item.openingDate}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenHistoricalAccount(item.account.id)}
                                    className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200/80 dark:border-indigo-800/60 text-xs font-bold transition-all cursor-pointer shadow-2xs active:scale-95"
                                    title={`Open ${item.account.name} Passbook`}
                                  >
                                    <span>View Passbook</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}

                {/* TAB 2: INVESTMENTS */}
                {historicalComponentTab === 'investments' && (
                  <div className="space-y-3">
                    {historicalData.investmentSnapshots.length === 0 ? (
                      <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-2">
                        <TrendingUp className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                        <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                          No Investment Holdings on {historicalData.targetDateFormatted}
                        </p>
                        <p className="text-xs text-slate-400 max-w-sm mx-auto">
                          Your investment portfolio either did not have active buy orders on this date or started at a later date.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            clearModalOpenedFromTools();
                            setIsExtendedToolsOpen(false);
                            setActiveTab('investments');
                            onClose();
                          }}
                          className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-xs transition-all cursor-pointer"
                        >
                          <span>Open Live Portfolio</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {historicalData.investmentSnapshots
                          .filter((item) => {
                            if (!componentSearchQuery.trim()) return true;
                            const q = componentSearchQuery.toLowerCase();
                            return (
                              item.holding.symbol.toLowerCase().includes(q) ||
                              item.holding.name.toLowerCase().includes(q) ||
                              item.holding.assetType.toLowerCase().includes(q)
                            );
                          })
                          .map((item) => {
                            const isStock = item.holding.assetType === 'stock';
                            const isMF = item.holding.assetType === 'mutual_fund';
                            return (
                              <div
                                key={item.holding.id}
                                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs hover:border-emerald-300 dark:hover:border-emerald-700 transition-all"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="flex items-center gap-3 min-w-0">
                                    <div
                                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-2xs ${
                                        isStock
                                          ? 'bg-purple-500/10 text-purple-600 border border-purple-500/20'
                                          : isMF
                                          ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                                          : 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                                      }`}
                                    >
                                      {isStock ? (
                                        <TrendingUp className="w-5 h-5" />
                                      ) : isMF ? (
                                        <Coins className="w-5 h-5" />
                                      ) : (
                                        <ShieldCheck className="w-5 h-5" />
                                      )}
                                    </div>
                                    <div className="min-w-0">
                                      <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                        {item.holding.symbol || item.holding.name}
                                      </h4>
                                      <p className="text-xs text-slate-400 truncate">
                                        {item.holding.name}
                                      </p>
                                      <div className="flex items-center gap-1.5 flex-wrap mt-1">
                                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 uppercase">
                                          {item.holding.assetType.replace('_', ' ')}
                                        </span>
                                        <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                          Qty: {item.quantity.toLocaleString('en-IN')}
                                        </span>
                                      </div>
                                    </div>
                                  </div>

                                  <div className="text-right shrink-0">
                                    <span className="text-[10px] font-semibold text-slate-400 block">
                                      ~₹{item.price.toFixed(1)} / unit
                                    </span>
                                    <span className="text-sm sm:text-base font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums block mt-0.5">
                                      {formatINR(item.value)}
                                    </span>
                                  </div>
                                </div>

                                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
                                  <span className="text-[11px] text-slate-400">
                                    Valuation as of {historicalData.targetDateFormatted}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenHistoricalHolding(item.holding.id)}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200/80 dark:border-emerald-800/60 text-xs font-bold transition-all cursor-pointer shadow-2xs active:scale-95"
                                    title={`Open ${item.holding.symbol || item.holding.name} in Portfolio`}
                                  >
                                    <span>View Holding</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 3: DEBTS & RECEIVABLES */}
                {historicalComponentTab === 'debts' && (
                  <div className="space-y-3">
                    {historicalData.debtSnapshots.length === 0 ? (
                      <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-2">
                        <HandCoins className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                        <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                          No Outstanding Debts on {historicalData.targetDateFormatted}
                        </p>
                        <p className="text-xs text-slate-400 max-w-sm mx-auto">
                          No money lent to contacts or borrowed liabilities were active as of this date.
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {historicalData.debtSnapshots
                          .filter((item) => {
                            if (!componentSearchQuery.trim()) return true;
                            const q = componentSearchQuery.toLowerCase();
                            return (
                              item.debt.personName.toLowerCase().includes(q) ||
                              item.type.toLowerCase().includes(q)
                            );
                          })
                          .map((item) => {
                            const isLent = item.type === 'lent';
                            return (
                              <div
                                key={item.debt.id}
                                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="flex items-center gap-3 min-w-0">
                                    <div
                                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-2xs ${
                                        isLent
                                          ? 'bg-cyan-500/10 text-cyan-600 border border-cyan-500/20'
                                          : 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                                      }`}
                                    >
                                      {isLent ? <HandCoins className="w-5 h-5" /> : <Coins className="w-5 h-5" />}
                                    </div>
                                    <div className="min-w-0">
                                      <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                        {item.debt.personName}
                                      </h4>
                                      <span
                                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-block mt-0.5 border ${
                                          isLent
                                            ? 'bg-cyan-50 dark:bg-cyan-950/60 text-cyan-700 dark:text-cyan-400 border-cyan-200 dark:border-cyan-800'
                                            : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800'
                                        }`}
                                      >
                                        {isLent ? 'Money Lent (Receivable)' : 'Money Borrowed (Payable)'}
                                      </span>
                                    </div>
                                  </div>

                                  <div className="text-right shrink-0">
                                    <span className="text-[10px] text-slate-400 block font-medium">Balance</span>
                                    <span
                                      className={`text-base font-extrabold tabular-nums block ${
                                        isLent ? 'text-cyan-600 dark:text-cyan-400' : 'text-amber-600 dark:text-amber-400'
                                      }`}
                                    >
                                      {formatINR(item.balance)}
                                    </span>
                                  </div>
                                </div>

                                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
                                  <span className="text-[11px] text-slate-400">
                                    Created: {item.debt.createdAt.slice(0, 10)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={handleOpenHistoricalDebt}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-50 dark:bg-cyan-950/60 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-100 dark:hover:bg-cyan-900/60 border border-cyan-200/80 dark:border-cyan-800/60 text-xs font-bold transition-all cursor-pointer shadow-2xs active:scale-95"
                                  >
                                    <span>Open Debts</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 4: LOANS & EMIS */}
                {historicalComponentTab === 'loans' && (
                  <div className="space-y-3">
                    {historicalData.loanSnapshots.length === 0 ? (
                      <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-2">
                        <Calculator className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                        <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                          No Active Loans on {historicalData.targetDateFormatted}
                        </p>
                        <p className="text-xs text-slate-400 max-w-sm mx-auto">
                          No active loans or EMI schedules were outstanding as of this historical date.
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {historicalData.loanSnapshots
                          .filter((item) => {
                            if (!componentSearchQuery.trim()) return true;
                            const q = componentSearchQuery.toLowerCase();
                            return (
                              item.loan.name.toLowerCase().includes(q) ||
                              ((item.loan as any).type?.toLowerCase().includes(q) ?? false)
                            );
                          })
                          .map((item) => (
                            <div
                              key={item.loan.id}
                              className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0">
                                  <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-600 border border-indigo-500/20 flex items-center justify-center shrink-0 shadow-2xs">
                                    <Calculator className="w-5 h-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                      {item.loan.name}
                                    </h4>
                                    <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 capitalize">
                                        {((item.loan as any).type) || 'Loan'}
                                      </span>
                                      <span className="text-[10px] font-mono text-slate-400">
                                        EMI: {formatINR(item.loan.emiAmount)}/mo
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                <div className="text-right shrink-0">
                                  <span className="text-[10px] text-slate-400 block font-medium">Est. Principal Due</span>
                                  <span className="text-base font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums block">
                                    {formatINR(item.outstanding)}
                                  </span>
                                </div>
                              </div>

                              <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between">
                                <span className="text-[11px] text-slate-400">
                                  Started: {item.loan.startDate} · Total: {formatINR(item.loan.totalAmount)}
                                </span>
                                <button
                                  type="button"
                                  onClick={handleOpenHistoricalLoan}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200/80 dark:border-indigo-800/60 text-xs font-bold transition-all cursor-pointer shadow-2xs active:scale-95"
                                >
                                  <span>Open Loans</span>
                                  <ExternalLink className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* AUDIT METHODOLOGY NOTE */}
            <div className="p-4 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 text-xs text-slate-700 dark:text-slate-300 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-slate-900 dark:text-white">Historical Ledger Replay Methodology</p>
                <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                  This snapshot is calculated retrospectively by rolling back account transactions, trade book orders, individual IOUs, and amortizing loan principal up to {historicalData.targetDateFormatted}.
                </p>
              </div>
            </div>
          </div>
        </main>

        {/* Footer */}
        <footer className="border-t border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-8 pt-2.5 pb-safe flex items-center justify-between shrink-0 shadow-2xs">
          <button
            type="button"
            onClick={() => setHistoricalViewDate(null)}
            className="px-4 py-2 rounded-xl border border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 text-xs font-bold hover:bg-indigo-50 dark:hover:bg-indigo-950/50 cursor-pointer transition-colors"
          >
            ← Return to Live Net Worth
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors shadow-2xs"
          >
            Done
          </button>
        </footer>
      </div>
    );
  }

  return (
    <div
      className={`fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col w-full h-full overflow-hidden animate-in fade-in duration-200 ${
        isOpen ? '' : 'hidden pointer-events-none'
      }`}
      aria-hidden={!isOpen || undefined}
    >
      {/* Crisp Full Screen Top App Bar */}
      <header className="border-b border-slate-200/80 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-4 sm:px-8 py-2.5 sm:py-3.5 pt-safe flex items-center justify-between shrink-0 shadow-2xs">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 sm:p-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer mr-0.5"
            title="Back"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center justify-center shrink-0">
            <Scale className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
                Net Worth
              </h1>
              <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.2 rounded-full border border-emerald-200 dark:border-emerald-800">
                Real-Time
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate hidden sm:block">
              Consolidated Assets & Liabilities
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 sm:p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            title="Close Net Worth"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Main Full Screen Scrollable Body */}
      <main ref={mainScrollRef as any} className="flex-1 overflow-y-auto p-3.5 sm:p-6 lg:p-8 pb-safe pb-24">
        <div className="max-w-5xl mx-auto w-full space-y-5 sm:space-y-6">
          {netWorthCards
            .filter((c) => c.visible)
            .map((card) => {
              switch (card.id) {
                case 'networth_summary':
                  return (
                    <div key="networth_summary" className="p-5 sm:p-7 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm relative overflow-hidden">
            <div className="absolute -right-12 -bottom-12 w-56 h-56 rounded-full bg-emerald-500/15 blur-3xl pointer-events-none" />
            <div className="absolute -left-12 -top-12 w-56 h-56 rounded-full bg-blue-500/10 blur-3xl pointer-events-none" />

            <div className="relative z-10 space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    Consolidated Net Worth
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-medium hidden sm:inline">
                    · {bankAccounts.length} Banks · {holdings.length} Holdings · {activeLoans.length} Loans
                  </span>
                </div>

                {/* Consolidated Card Right-Side Action Controls */}
                <div className="flex items-center gap-2 shrink-0">
                  {/* HTML View Button */}
                  <button
                    type="button"
                    onClick={handleOpenHtmlViewer}
                    className="flex items-center gap-1.5 px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 active:scale-95 rounded-xl shadow-xs transition-all cursor-pointer shrink-0"
                    title="Open interactive in-app HTML balance sheet"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>HTML View</span>
                  </button>

                  {/* PDF Print / Export Button */}
                  <button
                    type="button"
                    onClick={handleExportPDF}
                    disabled={isExporting}
                    className="flex items-center gap-1.5 px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-white/10 hover:bg-emerald-100 dark:hover:bg-white/20 active:scale-95 rounded-xl border border-emerald-200 dark:border-white/20 transition-all cursor-pointer shrink-0 shadow-xs disabled:opacity-50"
                    title="Export beautiful PDF Dossier with all charts and tables"
                  >
                    <Printer className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>PDF Print</span>
                  </button>

                  {/* Download HTML Button */}
                  <button
                    type="button"
                    onClick={handleDownloadHTML}
                    className="hidden lg:flex items-center gap-1.5 px-2.5 py-1.5 sm:py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 rounded-xl border border-slate-200 dark:border-white/10 transition-colors cursor-pointer shrink-0"
                    title="Download standalone HTML report"
                  >
                    <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  </button>
                </div>
              </div>

              {/* Net Worth Headline Display */}
              <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
                <div
                  className="text-3xl sm:text-5xl font-extrabold tracking-tight tabular-nums text-slate-900 dark:text-white"
                  title={formatINR(netWorth, true)}
                >
                  {formatINR(netWorth, true)}
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-lg ${
                      netWorth >= 0
                        ? 'bg-emerald-500/15 text-emerald-900 dark:text-emerald-300 border border-emerald-500/30 font-extrabold'
                        : 'bg-rose-500/15 text-rose-900 dark:text-rose-300 border border-rose-500/30 font-extrabold'
                    }`}
                  >
                    {netWorth >= 0 ? (
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    ) : (
                      <ArrowDownRight className="w-3.5 h-3.5" />
                    )}
                    {netWorth >= 0 ? 'Positive Wealth' : 'Net Liability'}
                  </span>
                </div>
              </div>

              {/* Wealth Components Breakdown Bar */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-2.5 flex items-center justify-between flex-wrap gap-2">
                  <span className="font-extrabold text-slate-900 dark:text-slate-300">
                    Wealth Components Breakdown
                  </span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    Click any card to open module
                  </span>
                </div>

                {/* 6 Terms Grid - Interactive Navigation */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-2.5">
                  {/* 1. Bank Balances (+) -> Accounts */}
                  <button
                    type="button"
                    onClick={() => handleNavigateSection('bank')}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:border-blue-400/50 flex flex-col justify-between text-left transition-all cursor-pointer active:scale-95 group shadow-xs"
                    title="Click to view all Bank & Cash Accounts"
                  >
                    <div className="flex items-center justify-between gap-1 text-blue-600 dark:text-blue-400 text-[11px] font-bold">
                      <div className="flex items-center gap-1.5 truncate">
                        <Landmark className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">+ Bank & Cash</span>
                      </div>
                      <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white mt-1.5 truncate">
                      {formatINR(totalBankBalances, false)}
                    </div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 group-hover:text-blue-600 dark:group-hover:text-blue-300 font-medium transition-colors mt-0.5 truncate block">
                      Accounts →
                    </span>
                  </button>

                  {/* 2. Credit Card Dues (-) -> Accounts */}
                  <button
                    type="button"
                    onClick={() => handleNavigateSection('credit_card')}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:border-rose-400/50 flex flex-col justify-between text-left transition-all cursor-pointer active:scale-95 group shadow-xs"
                    title="Click to manage Credit Card dues in Accounts"
                  >
                    <div className="flex items-center justify-between gap-1 text-rose-600 dark:text-rose-400 text-[11px] font-bold">
                      <div className="flex items-center gap-1.5 truncate">
                        <CreditCard className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">− CC Dues</span>
                      </div>
                      <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    <div className="text-sm font-extrabold tabular-nums text-rose-600 dark:text-rose-300 mt-1.5 truncate">
                      {formatINR(totalCreditCardDues, false)}
                    </div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 group-hover:text-rose-600 dark:group-hover:text-rose-300 font-medium transition-colors mt-0.5 truncate block">
                      Cards →
                    </span>
                  </button>

                  {/* 3. Money Lent (+) -> Debts */}
                  <button
                    type="button"
                    onClick={() => handleNavigateSection('lent')}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:border-cyan-400/50 flex flex-col justify-between text-left transition-all cursor-pointer active:scale-95 group shadow-xs"
                    title="Click to view Receivables / Money Lent in Debts"
                  >
                    <div className="flex items-center justify-between gap-1 text-cyan-600 dark:text-cyan-400 text-[11px] font-bold">
                      <div className="flex items-center gap-1.5 truncate">
                        <HandCoins className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">+ Money Lent</span>
                      </div>
                      <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    <div className="text-sm font-extrabold tabular-nums text-slate-900 dark:text-white mt-1.5 truncate">
                      {formatINR(totalMoneyLent, false)}
                    </div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 group-hover:text-cyan-600 dark:group-hover:text-cyan-300 font-medium transition-colors mt-0.5 truncate block">
                      Debts →
                    </span>
                  </button>

                  {/* 4. Money Borrowed (-) -> Debts */}
                  <button
                    type="button"
                    onClick={() => handleNavigateSection('borrowed')}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:border-amber-400/50 flex flex-col justify-between text-left transition-all cursor-pointer active:scale-95 group shadow-xs"
                    title="Click to view Payables / Money Borrowed in Debts"
                  >
                    <div className="flex items-center justify-between gap-1 text-amber-600 dark:text-amber-400 text-[11px] font-bold">
                      <div className="flex items-center gap-1.5 truncate">
                        <Coins className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">− Borrowed</span>
                      </div>
                      <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    <div className="text-sm font-extrabold tabular-nums text-amber-600 dark:text-amber-300 mt-1.5 truncate">
                      {formatINR(totalMoneyBorrowed, false)}
                    </div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 group-hover:text-amber-600 dark:group-hover:text-amber-300 font-medium transition-colors mt-0.5 truncate block">
                      Debts →
                    </span>
                  </button>

                  {/* 5. Investments (+) -> Investments */}
                  <button
                    type="button"
                    onClick={() => handleNavigateSection('investments')}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:border-emerald-400/50 flex flex-col justify-between text-left transition-all cursor-pointer active:scale-95 group shadow-xs"
                    title="Click to view Portfolio (Stocks, Mutual Funds, Bonds) in Investments"
                  >
                    <div className="flex items-center justify-between gap-1 text-emerald-600 dark:text-emerald-400 text-[11px] font-bold">
                      <div className="flex items-center gap-1.5 truncate">
                        <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">+ Investments</span>
                      </div>
                      <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    <div className="text-sm font-extrabold tabular-nums text-emerald-600 dark:text-emerald-300 mt-1.5 truncate">
                      {formatINR(totalInvestments, false)}
                    </div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 group-hover:text-emerald-600 dark:group-hover:text-emerald-300 font-medium transition-colors mt-0.5 truncate block">
                      Investments →
                    </span>
                  </button>

                  {/* 6. Loans (-) -> Loans */}
                  <button
                    type="button"
                    onClick={() => handleNavigateSection('loans')}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 hover:border-indigo-400/50 flex flex-col justify-between text-left transition-all cursor-pointer active:scale-95 group shadow-xs"
                    title="Click to manage Loans & EMIs in Loans Manager"
                  >
                    <div className="flex items-center justify-between gap-1 text-indigo-600 dark:text-indigo-400 text-[11px] font-bold">
                      <div className="flex items-center gap-1.5 truncate">
                        <Calculator className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">− Loans</span>
                      </div>
                      <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    <div className="text-sm font-extrabold tabular-nums text-indigo-600 dark:text-indigo-300 mt-1.5 truncate">
                      {formatINR(totalLoans, false)}
                    </div>
                    <span className="text-[9px] text-slate-500 dark:text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-300 font-medium transition-colors mt-0.5 truncate block">
                      Loans →
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
                  );
                case 'networth_distribution':
                  return (
                    <div key="networth_distribution" className="p-4 sm:p-6 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <PieChartIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                    Wealth Distribution
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Asset & liability allocation breakdown
                </p>
              </div>

              {/* Segmented View Control */}
              <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 self-start sm:self-auto border border-slate-200/80 dark:border-slate-700/80">
                <button
                  type="button"
                  onClick={() => setPieMode('assets')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                    pieMode === 'assets'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Assets
                </button>
                <button
                  type="button"
                  onClick={() => setPieMode('assets_vs_liabilities')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                    pieMode === 'assets_vs_liabilities'
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Assets vs Debt
                </button>
              </div>
            </div>

            {/* Pie Chart Display & Visual Legend */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
              {/* Donut Chart */}
              <div className="lg:col-span-6 flex flex-col items-center justify-center relative min-h-[240px]">
                {activePieData.length > 0 ? (
                  isOpen && isChartsReady ? (
                    <ResponsiveContainer width="100%" height={240}>
                      <PieChart>
                        <Pie
                          data={activePieData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={55}
                          outerRadius={95}
                          paddingAngle={activePieData.length > 1 ? 3 : 0}
                          stroke="#ffffff"
                          strokeWidth={activePieData.length > 1 ? 1 : 0}
                        >
                          {activePieData.map((entry, index) => (
                            <Cell key={`cell-${entry.id}-${index}`} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip trigger="click"
                          content={<CurrencyChartTooltip />}
                          wrapperStyle={chartTooltipWrapperStyle}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="w-full h-[240px]" />
                  )
                ) : (
                  <div className="py-12 text-center text-xs text-slate-400">
                    No active assets logged yet.
                  </div>
                )}

                {/* Donut Center Total Label */}
                {activePieData.length > 0 && (
                  <div className="absolute pointer-events-none text-center">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 block">
                      {pieMode === 'assets' ? 'Total Assets' : 'Net Total'}
                    </span>
                    <span className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tabular-nums block">
                      {formatCompactINR(pieMode === 'assets' ? totalGrossAssets : netWorth)}
                    </span>
                  </div>
                )}
              </div>

              {/* Interactive Legend List */}
              <div className="lg:col-span-6 space-y-2">
                {activePieData.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNavigateSection(item.id)}
                      className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/70 dark:border-slate-800 hover:border-emerald-500/40 text-xs transition-all cursor-pointer text-left group active:scale-[0.99] shadow-2xs"
                      title={`Click to open ${item.name} in its dedicated workspace`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-3 h-3 rounded-full shrink-0 group-hover:scale-110 transition-transform"
                          style={{ backgroundColor: item.color }}
                        />
                        <Icon className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 group-hover:text-emerald-500 transition-colors shrink-0" />
                        <span className="font-semibold text-slate-800 dark:text-slate-200 truncate group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                          {item.name}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 ml-2">
                        <span className="font-extrabold tabular-nums text-slate-900 dark:text-white">
                          {formatINR(item.value, false)}
                        </span>
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                          ({item.percentage}%)
                        </span>
                        <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 opacity-0 group-hover:opacity-100 group-hover:text-emerald-500 transition-opacity ml-1 shrink-0" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
                  );
                case 'networth_growth_bar':
                  return (
                    <div key="networth_growth_bar" className="p-4 sm:p-6 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                    Growth Bar Chart
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Interval comparisons for Net Worth, Assets, and Liabilities
                </p>
              </div>

              {/* Controls: Metric Switcher + Timeline Switcher */}
              <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto">
                {/* Metric Selector for Bar */}
                <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80">
                  {(
                    [
                      { key: 'net_worth', label: 'Net Worth' },
                      { key: 'assets', label: 'Assets' },
                      { key: 'liabilities', label: 'Liabilities' },
                    ] as { key: ChartMetric; label: string }[]
                  ).map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setBarMetric(m.key)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        barMetric === m.key
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* Timeline selector (Weeks, Months, Years, All Time) */}
                <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80">
                  {(
                    [
                      { key: 'week', label: 'Weeks' },
                      { key: 'month', label: 'Months' },
                      { key: 'year', label: 'Years' },
                      { key: 'all', label: 'All Time' },
                    ] as { key: TimelinePeriod; label: string }[]
                  ).map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setGrowthPeriod(p.key)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        growthPeriod === p.key
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Growth Metrics Summary Strip */}
            {growthStats && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Initial
                  </span>
                  <span className="text-xs sm:text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                    {formatINR(growthStats.startNetWorth, false)}
                  </span>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Current
                  </span>
                  <span className="text-xs sm:text-sm font-extrabold tabular-nums text-slate-900 dark:text-white">
                    {formatINR(growthStats.currentNetWorth, false)}
                  </span>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Net Change
                  </span>
                  <span
                    className={`text-xs sm:text-sm font-extrabold tabular-nums flex items-center gap-1 ${
                      growthStats.netChange >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {growthStats.netChange >= 0 ? '+' : ''}
                    {formatINR(growthStats.netChange, false)}
                  </span>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Growth %
                  </span>
                  <span
                    className={`text-xs sm:text-sm font-extrabold tabular-nums flex items-center gap-1 ${
                      growthStats.percentChange >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {growthStats.percentChange >= 0 ? '+' : ''}
                    {growthStats.percentChange.toFixed(2)}%
                  </span>
                </div>
              </div>
            )}

            {/* Recharts Bar Chart */}
            <div className="w-full pt-2 min-h-[270px]">
              {isOpen && isChartsReady ? (
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart
                    data={growthTimelineData}
                    margin={{ top: 22, right: 12, left: 10, bottom: 6 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.12} />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={{ stroke: '#cbd5e1', strokeWidth: 1 }}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                    />
                    <YAxis
                      domain={['auto', 'auto']}
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      tickFormatter={(v) => formatCompactINR(v)}
                    />
                    <Tooltip trigger="click"
                      wrapperStyle={chartTooltipWrapperStyle}
                      content={({ active, payload, coordinate }) => {
                        if (!active || !payload || !payload.length) return null;
                        const pt = payload[0].payload as NetWorthGrowthPoint;
                        return (
                          <ChartTooltipSurface coordinate={coordinate}>
                            <div className="font-bold border-b border-slate-200 pb-1 dark:border-slate-700">
                              {pt.fullDate}
                            </div>
                            <div className="flex flex-wrap justify-between items-center gap-x-2">
                              <span>Net Worth:</span>
                              <span className="font-bold tabular-nums">
                                {formatINR(pt.netWorth, true)}
                              </span>
                            </div>
                            <div className="flex flex-wrap justify-between items-center gap-x-2">
                              <span>Gross Assets:</span>
                              <span className="font-semibold tabular-nums">
                                {formatINR(pt.assets)}
                              </span>
                            </div>
                            <div className="flex flex-wrap justify-between items-center gap-x-2">
                              <span>Total Liabilities:</span>
                              <span className="font-semibold tabular-nums">
                                {formatINR(pt.liabilities)}
                              </span>
                            </div>
                            {pt.growth !== 0 && (
                              <div className="flex flex-wrap justify-between items-center gap-x-2 pt-1 border-t border-slate-200 dark:border-slate-700 text-[11px]">
                                <span>Period Change:</span>
                                <span
                                  className={`font-bold tabular-nums ${
                                    pt.growth > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                                  }`}
                                >
                                  {pt.growth >= 0 ? '+' : ''}
                                  {formatINR(pt.growth)} ({pt.growthPercent.toFixed(1)}%)
                                </span>
                              </div>
                            )}
                          </ChartTooltipSurface>
                        );
                      }}
                    />
                    <Bar
                      dataKey={barMetric === 'net_worth' ? 'netWorth' : barMetric}
                      isAnimationActive={false}
                      radius={[6, 6, 0, 0]}
                      shape={(props: any) => {
                        const { x, y, width, height, value } = props;
                        const isNegative = value < 0;
                        let fillColor = '#10b981';
                        if (barMetric === 'assets') fillColor = '#3b82f6';
                        else if (barMetric === 'liabilities') fillColor = '#f43f5e';
                        else if (isNegative) fillColor = '#f43f5e';

                        const barWidth = Math.max(16, Math.min(44, width * 0.7));
                        const barX = x + (width - barWidth) / 2;
                        const barY = isNegative ? y : y;
                        const barH = Math.max(4, Math.abs(height));

                        return (
                          <g>
                            <rect
                              x={barX}
                              y={barY}
                              width={barWidth}
                              height={barH}
                              fill={fillColor}
                              rx={4}
                              ry={4}
                            />
                            <text
                              x={barX + barWidth / 2}
                              y={isNegative ? barY + barH + 14 : barY - 6}
                              textAnchor="middle"
                              fill={fillColor}
                              fontSize={10}
                              fontWeight="bold"
                              className="tabular-nums"
                            >
                              {formatCompactINR(value)}
                            </text>
                          </g>
                        );
                      }}
                    />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="w-full h-[260px]" />
              )}
            </div>
          </div>
                  );
                case 'networth_trend_line':
                  return (
                    <div key="networth_trend_line" className="p-4 sm:p-6 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                    Growth Trend Line Chart
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Continuous wealth trajectory with multi-metric comparative curves
                </p>
              </div>

              {/* Line Chart Controls: Metric Switcher + Timeline Switcher */}
              <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto">
                {/* Metric Selector */}
                <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80">
                  {(
                    [
                      { key: 'compare', label: 'Compare All' },
                      { key: 'net_worth', label: 'Net Worth' },
                      { key: 'assets', label: 'Assets' },
                      { key: 'liabilities', label: 'Liabilities' },
                    ] as { key: LineChartMetric; label: string }[]
                  ).map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setLineMetric(m.key)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        lineMetric === m.key
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* Timeline Selector for Line Chart (Months, Years, All Time) */}
                <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80">
                  {(
                    [
                      { key: 'month', label: 'Months' },
                      { key: 'year', label: 'Years' },
                      { key: 'all', label: 'All Time' },
                    ] as { key: 'month' | 'year' | 'all'; label: string }[]
                  ).map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setLineTimeline(t.key)}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        lineTimeline === t.key
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Line / Area Chart View */}
            <div className="w-full pt-2 min-h-[280px]">
              {isOpen && isChartsReady ? (
                <ResponsiveContainer width="100%" height={260}>
                  {lineMetric === 'compare' ? (
                    <LineChart
                      data={lineChartData}
                      margin={{ top: 20, right: 14, left: 10, bottom: 6 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.12} />
                      <XAxis
                        dataKey="label"
                        tickLine={false}
                        axisLine={{ stroke: '#cbd5e1', strokeWidth: 1 }}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                      />
                      <YAxis
                        domain={['auto', 'auto']}
                        tickLine={false}
                        axisLine={false}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickFormatter={(v) => formatCompactINR(v)}
                      />
                      <Tooltip trigger="click"
                        content={<CurrencyChartTooltip />}
                        wrapperStyle={chartTooltipWrapperStyle}
                      />
                      <Legend
                        wrapperStyle={{ paddingTop: '8px', fontSize: '11px', fontWeight: 'bold' }}
                      />
                      <Line
                        type="monotone"
                        dataKey="assets"
                        name="Gross Assets"
                        stroke="#3b82f6"
                        strokeWidth={2.4}
                        dot={{ r: 3.5, fill: '#3b82f6' }}
                        activeDot={{ r: 5 }}
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="netWorth"
                        name="Net Worth"
                        stroke="#10b981"
                        strokeWidth={2.8}
                        dot={{ r: 4, fill: '#10b981' }}
                        activeDot={{ r: 6 }}
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="liabilities"
                        name="Total Liabilities"
                        stroke="#f43f5e"
                        strokeWidth={2}
                        strokeDasharray="4 3"
                        dot={{ r: 3, fill: '#f43f5e' }}
                        activeDot={{ r: 5 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  ) : (
                    <AreaChart
                      data={lineChartData}
                      margin={{ top: 20, right: 14, left: 10, bottom: 6 }}
                    >
                      <defs>
                        <linearGradient id="metricGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop
                            offset="5%"
                            stopColor={
                              lineMetric === 'assets'
                                ? '#3b82f6'
                                : lineMetric === 'liabilities'
                                ? '#f43f5e'
                                : '#10b981'
                            }
                            stopOpacity={0.35}
                          />
                          <stop
                            offset="95%"
                            stopColor={
                              lineMetric === 'assets'
                                ? '#3b82f6'
                                : lineMetric === 'liabilities'
                                ? '#f43f5e'
                                : '#10b981'
                            }
                            stopOpacity={0.0}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.12} />
                      <XAxis
                        dataKey="label"
                        tickLine={false}
                        axisLine={{ stroke: '#cbd5e1', strokeWidth: 1 }}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                      />
                      <YAxis
                        domain={['auto', 'auto']}
                        tickLine={false}
                        axisLine={false}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickFormatter={(v) => formatCompactINR(v)}
                      />
                      <Tooltip trigger="click"
                        content={<CurrencyChartTooltip />}
                        wrapperStyle={chartTooltipWrapperStyle}
                      />
                      <Area
                        type="monotone"
                        dataKey={lineMetric === 'net_worth' ? 'netWorth' : lineMetric}
                        name={
                          lineMetric === 'assets'
                            ? 'Gross Assets'
                            : lineMetric === 'liabilities'
                            ? 'Total Liabilities'
                            : 'Net Worth'
                        }
                        stroke={
                          lineMetric === 'assets'
                            ? '#3b82f6'
                            : lineMetric === 'liabilities'
                            ? '#f43f5e'
                            : '#10b981'
                        }
                        strokeWidth={2.8}
                        fillOpacity={1}
                        fill="url(#metricGrad)"
                        dot={{
                          r: 4,
                          fill:
                            lineMetric === 'assets'
                              ? '#3b82f6'
                              : lineMetric === 'liabilities'
                              ? '#f43f5e'
                              : '#10b981',
                        }}
                        activeDot={{ r: 6 }}
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  )}
                </ResponsiveContainer>
              ) : (
                <div className="w-full h-[260px]" />
              )}
            </div>
          </div>
                  );
                case 'networth_breakdown':
                  return (
                    <div key="networth_breakdown" className="p-4 sm:p-6 rounded-2xl sm:rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                    Interactive Asset & Liability Breakdown
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Click any category to seamlessly jump to its dedicated manager
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {/* Card 1: Bank & Liquid Accounts */}
              <button
                type="button"
                onClick={() => handleNavigateSection('bank')}
                className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 hover:border-blue-400/60 text-left transition-all cursor-pointer group shadow-2xs active:scale-[0.99] flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                      <Landmark className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 rounded-full border border-blue-200/60 dark:border-blue-800/60 flex items-center gap-1">
                      <span>Accounts</span>
                      <ArrowUpRight className="w-2.5 h-2.5" />
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-3">
                    Bank & Liquid Cash
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {bankAccounts.length} active savings, current & cash accounts
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-200/60 dark:border-slate-700/60 mt-3 flex items-baseline justify-between">
                  <span className="text-[11px] font-medium text-slate-400">Total Liquid</span>
                  <span className="font-extrabold text-sm tabular-nums text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                    {formatINR(totalBankBalances, false)}
                  </span>
                </div>
              </button>

              {/* Card 2: Investments Portfolio */}
              <button
                type="button"
                onClick={() => handleNavigateSection('investments')}
                className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 hover:border-emerald-400/60 text-left transition-all cursor-pointer group shadow-2xs active:scale-[0.99] flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                      <TrendingUp className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded-full border border-emerald-200/60 dark:border-emerald-800/60 flex items-center gap-1">
                      <span>Investments</span>
                      <ArrowUpRight className="w-2.5 h-2.5" />
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-3">
                    Investment Holdings
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {holdings.length} holdings · Stocks, MFs, PF & Bonds
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-200/60 dark:border-slate-700/60 mt-3 flex items-baseline justify-between">
                  <span className="text-[11px] font-medium text-slate-400">Valuation</span>
                  <span className="font-extrabold text-sm tabular-nums text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                    {formatINR(totalInvestments, false)}
                  </span>
                </div>
              </button>

              {/* Card 3: Debts & Counterparty Balances */}
              <button
                type="button"
                onClick={() => handleNavigateSection('debts')}
                className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 hover:border-cyan-400/60 text-left transition-all cursor-pointer group shadow-2xs active:scale-[0.99] flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 flex items-center justify-center">
                      <HandCoins className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-cyan-600 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-950/60 px-2 py-0.5 rounded-full border border-cyan-200/60 dark:border-cyan-800/60 flex items-center gap-1">
                      <span>Debts</span>
                      <ArrowUpRight className="w-2.5 h-2.5" />
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-3">
                    Debts & Split Expenses
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Lent: {formatINR(totalMoneyLent, false)} · Borrowed: {formatINR(totalMoneyBorrowed, false)}
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-200/60 dark:border-slate-700/60 mt-3 flex items-baseline justify-between">
                  <span className="text-[11px] font-medium text-slate-400">Net Receivable</span>
                  <span
                    className={`font-extrabold text-sm tabular-nums ${
                      totalMoneyLent >= totalMoneyBorrowed
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {totalMoneyLent >= totalMoneyBorrowed ? '+' : ''}
                    {formatINR(totalMoneyLent - totalMoneyBorrowed, false)}
                  </span>
                </div>
              </button>

              {/* Card 4: Credit Card Liabilities */}
              <button
                type="button"
                onClick={() => handleNavigateSection('credit_card')}
                className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 hover:border-rose-400/60 text-left transition-all cursor-pointer group shadow-2xs active:scale-[0.99] flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center">
                      <CreditCard className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 rounded-full border border-rose-200/60 dark:border-rose-800/60 flex items-center gap-1">
                      <span>Cards</span>
                      <ArrowUpRight className="w-2.5 h-2.5" />
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-3">
                    Credit Card Outstanding
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {creditCardAccounts.length} credit card statements
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-200/60 dark:border-slate-700/60 mt-3 flex items-baseline justify-between">
                  <span className="text-[11px] font-medium text-slate-400">Total Dues</span>
                  <span className="font-extrabold text-sm tabular-nums text-rose-600 dark:text-rose-400">
                    {formatINR(totalCreditCardDues, false)}
                  </span>
                </div>
              </button>

              {/* Card 5: Long-term Loans & EMIs */}
              <button
                type="button"
                onClick={() => handleNavigateSection('loans')}
                className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-700/80 hover:border-indigo-400/60 text-left transition-all cursor-pointer group shadow-2xs active:scale-[0.99] flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                      <Calculator className="w-4 h-4" />
                    </div>
                    <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-full border border-indigo-200/60 dark:border-indigo-800/60 flex items-center gap-1">
                      <span>Loans</span>
                      <ArrowUpRight className="w-2.5 h-2.5" />
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 dark:text-white text-sm mt-3">
                    Loans & EMIs
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {activeLoans.length} active structured loan facilities
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-200/60 dark:border-slate-700/60 mt-3 flex items-baseline justify-between">
                  <span className="text-[11px] font-medium text-slate-400">Principal Due</span>
                  <span className="font-extrabold text-sm tabular-nums text-indigo-600 dark:text-indigo-400">
                    {formatINR(totalLoans, false)}
                  </span>
                </div>
              </button>
            </div>
          </div>
                  );
                case 'networth_historical':
                  return (
                    <div key="networth_historical" className="p-5 sm:p-6 rounded-3xl bg-linear-to-br from-indigo-50/90 via-white to-purple-50/60 dark:from-indigo-950/40 dark:via-slate-900/80 dark:to-purple-950/30 border-2 border-indigo-200 dark:border-indigo-800/80 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0 border border-indigo-200 dark:border-indigo-700/60">
                    <History className="w-5 h-5 sm:w-6 sm:h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-black text-base sm:text-lg text-slate-900 dark:text-white tracking-tight">
                        Historical Net Worth
                      </h3>
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 bg-indigo-100 dark:bg-indigo-900/60 px-2.5 py-0.5 rounded-full border border-indigo-300 dark:border-indigo-700">
                        Time Machine
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Inspect your complete balance sheet, asset breakdown, and net worth as it stood on any exact past date
                    </p>
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-indigo-100 dark:border-indigo-900/40 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                      <Calendar className="w-4 h-4 text-indigo-500" />
                      <span>Target Date:</span>
                    </span>
                    <input
                      type="date"
                      max={toInputDate(new Date())}
                      value={selectedDateInput}
                      onChange={(e) => setSelectedDateInput(e.target.value)}
                      className="px-3 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-white shadow-2xs focus:ring-2 focus:ring-indigo-500 outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setHistoricalViewDate(selectedDateInput)}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-bold text-xs flex items-center gap-2 transition-all cursor-pointer shadow-sm ml-auto"
                  >
                    <span>Open Historical View</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                {/* Preset Shortcuts */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-bold text-slate-400">Quick Presets:</span>
                  {presetDates.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setSelectedDateInput(p.date);
                        setHistoricalViewDate(p.date);
                      }}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 border border-slate-200 dark:border-slate-700 hover:border-indigo-300 dark:hover:border-indigo-700 transition-all cursor-pointer active:scale-95 shadow-2xs"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
                  );
                default:
                  return null;
              }
            })}

          {/* Quick Customize Net Worth Screen Shortcut at End of Screen */}
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => {
                onClose();
                setIsCustomizeModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 transition-colors cursor-pointer border border-slate-200 dark:border-slate-800 shadow-xs active:scale-95"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
              <span>Customize Net Worth Cards</span>
            </button>
          </div>
        </div>
      </main>

      {/* Crisp Full Screen Footer */}
      <footer className="border-t border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-8 pt-2.5 pb-safe flex items-center justify-between shrink-0 shadow-2xs">
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Info className="w-4 h-4 text-emerald-500 shrink-0" />
          <span className="hidden sm:inline">
            Net Worth synchronizes in real-time with accounts, investment prices & loans.
          </span>
          <span className="sm:hidden">Auto-syncs with all accounts.</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportPDF}
            className="px-4 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold cursor-pointer transition-colors flex items-center gap-1.5 text-slate-700 dark:text-slate-300"
          >
            <Printer className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Export Dossier</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs sm:text-sm font-bold cursor-pointer transition-colors shadow-2xs"
          >
            Done
          </button>
        </div>
      </footer>
    </div>
  );
};
