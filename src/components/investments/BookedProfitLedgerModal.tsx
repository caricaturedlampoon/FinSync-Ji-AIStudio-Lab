import React, { useState, useMemo } from 'react';
import { InvestmentHolding, InvestmentTransaction } from '../../types';
import { formatINR, formatNumber, formatDate, parseDate } from '../../utils/formatters';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import {
  X,
  Search,
  Coins,
  ArrowUpRight,
  ArrowDownRight,
  TrendingUp,
  TrendingDown,
  ChevronRight,
  Filter,
  CheckCircle2,
  Calendar,
  Layers,
  Sparkles,
} from 'lucide-react';

export interface RealizedTradeRecord {
  id: string;
  holdingId: string;
  holdingSymbol: string;
  holdingName: string;
  assetType: string;
  date: string;
  quantitySold: number;
  salePrice: number;
  totalProceeds: number;
  costBasis: number;
  realizedPnL: number;
  realizedPnLPercent: number;
  notes?: string;
}

interface BookedProfitLedgerModalProps {
  isOpen: boolean;
  onClose: () => void;
  holdings: InvestmentHolding[];
  onSelectHolding?: (holdingId: string) => void;
}

export const BookedProfitLedgerModal: React.FC<BookedProfitLedgerModalProps> = ({
  isOpen,
  onClose,
  holdings,
  onSelectHolding,
}) => {
  useRegisterOverlay(isOpen, 'booked_profit_ledger_modal', 'Booked Profit Ledger', onClose);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'profit' | 'loss' | 'stock' | 'mutual_fund' | 'bonds_pf'>('all');
  const [sortBy, setSortBy] = useState<'date-desc' | 'date-asc' | 'pnl-desc' | 'pnl-asc'>('date-desc');

  // Compute FIFO realized trades across all holdings
  const realizedTrades = useMemo(() => {
    const records: RealizedTradeRecord[] = [];

    holdings.forEach((holding) => {
      const txs = [...(holding.transactions || [])].sort((a, b) => {
        const timeA = parseDate(a.date).getTime() || 0;
        const timeB = parseDate(b.date).getTime() || 0;
        return timeA - timeB;
      });

      interface BuyLot {
        quantity: number;
        price: number;
        date: string;
      }

      const buyLots: BuyLot[] = [];

      txs.forEach((t) => {
        if (t.type === 'buy') {
          const unitPrice = t.price > 0 ? t.price : t.quantity > 0 ? t.totalAmount / t.quantity : 0;
          buyLots.push({
            quantity: t.quantity,
            price: unitPrice,
            date: t.date,
          });
        } else if (t.type === 'sell' || (t.type === 'principal_repayment' && t.quantity > 0)) {
          let qtyToSell = t.quantity;
          let costOfSoldLots = 0;

          // FIFO match
          while (qtyToSell > 0.000001 && buyLots.length > 0) {
            const lot = buyLots[0];
            if (lot.quantity <= qtyToSell) {
              costOfSoldLots += lot.quantity * lot.price;
              qtyToSell -= lot.quantity;
              buyLots.shift();
            } else {
              costOfSoldLots += qtyToSell * lot.price;
              lot.quantity -= qtyToSell;
              qtyToSell = 0;
            }
          }

          if (qtyToSell > 0.000001) {
            costOfSoldLots += qtyToSell * (holding.averageBuyPrice || 0);
          }

          const proceeds = t.totalAmount;
          const pnl = proceeds - costOfSoldLots;
          const pnlPercent = costOfSoldLots > 0 ? (pnl / costOfSoldLots) * 100 : 0;
          const unitPrice = t.price > 0 ? t.price : t.quantity > 0 ? proceeds / t.quantity : 0;

          records.push({
            id: t.id || `${holding.id}_${t.date}_${t.quantity}`,
            holdingId: holding.id,
            holdingSymbol: holding.symbol,
            holdingName: holding.customDisplayName || holding.name || holding.symbol,
            assetType: holding.assetType,
            date: t.date,
            quantitySold: t.quantity,
            salePrice: unitPrice,
            totalProceeds: proceeds,
            costBasis: costOfSoldLots,
            realizedPnL: pnl,
            realizedPnLPercent: pnlPercent,
            notes: t.notes,
          });
        }
      });
    });

    return records;
  }, [holdings]);

  // Overall Summary Metrics
  const summary = useMemo(() => {
    let totalRealizedPnL = 0;
    let totalProceeds = 0;
    let totalCostBasis = 0;
    let profitableCount = 0;
    let lossCount = 0;

    realizedTrades.forEach((trade) => {
      totalRealizedPnL += trade.realizedPnL;
      totalProceeds += trade.totalProceeds;
      totalCostBasis += trade.costBasis;
      if (trade.realizedPnL >= 0) {
        profitableCount++;
      } else {
        lossCount++;
      }
    });

    const overallReturnPercent = totalCostBasis > 0 ? (totalRealizedPnL / totalCostBasis) * 100 : 0;

    return {
      totalRealizedPnL,
      totalProceeds,
      totalCostBasis,
      overallReturnPercent,
      totalTrades: realizedTrades.length,
      profitableCount,
      lossCount,
    };
  }, [realizedTrades]);

  // Filtered & Sorted Trades
  const filteredTrades = useMemo(() => {
    let list = [...realizedTrades];

    if (filterType === 'profit') {
      list = list.filter((t) => t.realizedPnL >= 0);
    } else if (filterType === 'loss') {
      list = list.filter((t) => t.realizedPnL < 0);
    } else if (filterType === 'stock') {
      list = list.filter((t) => t.assetType === 'stock');
    } else if (filterType === 'mutual_fund') {
      list = list.filter((t) => t.assetType === 'mutual_fund');
    } else if (filterType === 'bonds_pf') {
      list = list.filter((t) => t.assetType === 'bond' || t.assetType === 'sgb' || t.assetType === 'pf');
    }

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.holdingName.toLowerCase().includes(q) ||
          t.holdingSymbol.toLowerCase().includes(q) ||
          (t.notes && t.notes.toLowerCase().includes(q))
      );
    }

    list.sort((a, b) => {
      if (sortBy === 'date-desc') {
        return (parseDate(b.date).getTime() || 0) - (parseDate(a.date).getTime() || 0);
      }
      if (sortBy === 'date-asc') {
        return (parseDate(a.date).getTime() || 0) - (parseDate(b.date).getTime() || 0);
      }
      if (sortBy === 'pnl-desc') {
        return b.realizedPnL - a.realizedPnL;
      }
      if (sortBy === 'pnl-asc') {
        return a.realizedPnL - b.realizedPnL;
      }
      return 0;
    });

    return list;
  }, [realizedTrades, filterType, searchQuery, sortBy]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 pt-[var(--safe-area-top,env(safe-area-inset-top,0px))] sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-2xl bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col max-h-[min(92vh,calc(100dvh-var(--safe-area-top,0px)))] sm:max-h-[85vh] border border-slate-100 dark:border-slate-800 overflow-hidden animate-in slide-in-from-bottom duration-250"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-100 dark:border-slate-800 shrink-0 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200/60 dark:border-emerald-800/60 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <Coins className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">
                  Booked Profit Ledger
                </h3>
                <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  {summary.totalTrades} {summary.totalTrades === 1 ? 'Exit' : 'Exits'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Audit history of all realized gains and exit transactions
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1">
          {/* Top Summary Card */}
          <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-emerald-500/10 via-emerald-500/5 to-transparent border border-emerald-500/20 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Cumulative Realized Returns
              </span>
              <span
                className={`inline-flex items-center gap-1 text-xs font-black px-2.5 py-0.5 rounded-full ${
                  summary.totalRealizedPnL >= 0
                    ? 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-300/60 dark:border-emerald-700/60'
                    : 'bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 border border-rose-300/60 dark:border-rose-700/60'
                }`}
              >
                {summary.totalRealizedPnL >= 0 ? (
                  <ArrowUpRight className="w-3.5 h-3.5" />
                ) : (
                  <ArrowDownRight className="w-3.5 h-3.5" />
                )}
                {summary.totalRealizedPnL >= 0 ? '+' : ''}
                {summary.overallReturnPercent.toFixed(2)}% on exited cost
              </span>
            </div>

            <div className="flex items-baseline gap-2">
              <span
                className={`text-2xl sm:text-3xl font-black tabular-nums tracking-tight ${
                  summary.totalRealizedPnL >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {summary.totalRealizedPnL >= 0 ? '+' : ''}
                {formatINR(summary.totalRealizedPnL)}
              </span>
            </div>

            {/* Sub-metrics */}
            <div className="pt-3 border-t border-emerald-500/15 grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold block">
                  Total Exited Value
                </span>
                <span className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                  {formatINR(summary.totalProceeds)}
                </span>
              </div>
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold block">
                  Original Cost Basis
                </span>
                <span className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                  {formatINR(summary.totalCostBasis)}
                </span>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold block">
                  Win / Loss Ratio
                </span>
                <span className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200">
                  <span className="text-emerald-600 dark:text-emerald-400 font-extrabold">{summary.profitableCount}W</span>
                  {' / '}
                  <span className="text-rose-600 dark:text-rose-400 font-extrabold">{summary.lossCount}L</span>
                </span>
              </div>
            </div>
          </div>

          {/* Search & Filter Bar */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search trades by stock or fund name..."
                className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 absolute right-2 top-1/2 -translate-y-1/2"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Filter Tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs scrollbar-none">
              {(
                [
                  { id: 'all', label: 'All Trades' },
                  { id: 'profit', label: 'Profitable' },
                  { id: 'loss', label: 'Losses' },
                  { id: 'stock', label: 'Stocks' },
                  { id: 'mutual_fund', label: 'Mutual Funds' },
                  { id: 'bonds_pf', label: 'Bonds & PF' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterType(tab.id)}
                  className={`px-3 py-1.5 rounded-xl font-bold whitespace-nowrap transition-colors cursor-pointer text-xs ${
                    filterType === tab.id
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-xs'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Ledger Items List */}
          {filteredTrades.length === 0 ? (
            <div className="py-12 px-4 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 space-y-2">
              <Coins className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                {realizedTrades.length === 0
                  ? 'No booked profit or sell transactions yet'
                  : 'No exit trades match the selected filter'}
              </p>
              <p className="text-xs text-slate-400 max-w-xs mx-auto">
                {realizedTrades.length === 0
                  ? 'When you sell shares or redeem mutual funds, realized profits and losses will be logged here.'
                  : 'Try clearing your search query or selecting "All Trades".'}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredTrades.map((trade) => {
                const isProfitable = trade.realizedPnL >= 0;
                return (
                  <div
                    key={trade.id}
                    className="p-3.5 sm:p-4 rounded-2xl bg-slate-50/80 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 transition-all flex flex-col gap-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                            {trade.holdingName}
                          </h4>
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-300 uppercase tracking-wider shrink-0">
                            {trade.assetType === 'mutual_fund' ? 'MF' : trade.assetType}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          <span>{trade.holdingSymbol}</span>
                          <span>•</span>
                          <span className="flex items-center gap-1">
                            <Calendar className="w-3 h-3 text-slate-400" />
                            {formatDate(trade.date)}
                          </span>
                        </div>
                      </div>

                      {/* Realized Profit Badge */}
                      <div className="text-right shrink-0">
                        <div
                          className={`text-sm sm:text-base font-black tabular-nums flex items-center justify-end gap-1 ${
                            isProfitable
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {isProfitable ? (
                            <TrendingUp className="w-3.5 h-3.5" />
                          ) : (
                            <TrendingDown className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {isProfitable ? '+' : ''}
                            {formatINR(trade.realizedPnL)}
                          </span>
                        </div>
                        <span
                          className={`text-[11px] font-bold tabular-nums block ${
                            isProfitable
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {isProfitable ? '+' : ''}
                          {trade.realizedPnLPercent.toFixed(2)}%
                        </span>
                      </div>
                    </div>

                    {/* Trade Details Grid */}
                    <div className="pt-2 border-t border-slate-200/60 dark:border-slate-800/80 grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <span className="text-[10px] text-slate-400 block">Exited Qty</span>
                        <span className="font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                          {formatNumber(trade.quantitySold, 3)} @ ₹{formatNumber(trade.salePrice, 2)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block">Sale Value</span>
                        <span className="font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                          {formatINR(trade.totalProceeds)}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-slate-400 block">Cost Basis</span>
                        <span className="font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                          {formatINR(trade.costBasis)}
                        </span>
                      </div>
                    </div>

                    {/* View holding action button if callback provided */}
                    {onSelectHolding && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onSelectHolding(trade.holdingId);
                        }}
                        className="mt-0.5 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 flex items-center justify-end gap-1 cursor-pointer"
                      >
                        <span>View Position & Holdings</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 pt-4 pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] sm:p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-slate-900 text-white dark:bg-white dark:text-slate-900 font-bold text-xs sm:text-sm hover:opacity-90 transition-opacity cursor-pointer shadow-xs"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
