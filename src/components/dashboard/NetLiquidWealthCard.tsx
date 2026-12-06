import React from 'react';
import { useApp } from '../../context/AppContext';
import { formatINR } from '../../utils/formatters';
import { Settings, Scale } from 'lucide-react';

export const NetLiquidWealthCard: React.FC = () => {
  const {
    netLiquidWealth,
    accounts,
    openSettingsTab,
    setIsNetWorthModalOpen,
    setActiveTab,
    setSelectedAccountId,
  } = useApp();

  const liquidAccountsCount = accounts.filter((a) => a.includeInNetLiquid).length;

  return (
    <div
      data-tour="home-liquid-wealth"
      className="p-4 sm:p-5 md:p-6 rounded-3xl bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200/90 dark:border-slate-800 shadow-sm relative overflow-hidden font-sans"
    >
      {/* Subtle background glow */}
      <div className="absolute -right-8 -bottom-8 w-44 h-44 rounded-full bg-emerald-500/10 blur-2xl pointer-events-none" />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 relative z-10 min-w-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 shrink-0">
              Net Liquid Wealth
            </span>
            <button
              type="button"
              onClick={() => {
                setSelectedAccountId(null);
                setActiveTab('accounts');
              }}
              className="text-[10px] px-2 py-0.5 rounded-md bg-slate-100 hover:bg-emerald-50 dark:bg-white/10 dark:hover:bg-emerald-950/40 text-slate-700 dark:text-slate-300 hover:text-emerald-600 font-bold shrink-0 border border-slate-200 dark:border-transparent transition-colors cursor-pointer"
              title="View all bank accounts & passbooks"
            >
              {liquidAccountsCount} Accounts Configured
            </button>
          </div>

          <div
            className="text-xl sm:text-3xl md:text-4xl font-extrabold tabular-nums tracking-tight text-slate-900 dark:text-white mt-1 truncate block"
            title={formatINR(netLiquidWealth, true)}
          >
            {formatINR(netLiquidWealth, true)}
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-md line-clamp-2">
            Total liquid cash in savings, current accounts, and wallets configured in settings.
          </p>
        </div>

        {/* Actions CTA Buttons */}
        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <button
            type="button"
            onClick={() => setIsNetWorthModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/20 dark:hover:bg-emerald-500/30 rounded-xl border border-emerald-200 dark:border-emerald-500/30 transition-colors shrink-0 whitespace-nowrap cursor-pointer active:scale-95"
            title="Open comprehensive Net Worth breakdown"
          >
            <Scale className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>View Net Worth</span>
          </button>

          <button
            type="button"
            onClick={() => openSettingsTab('liquid_wealth')}
            className="flex items-center gap-1.5 px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 hover:bg-slate-200 dark:bg-white/10 dark:hover:bg-white/15 rounded-xl border border-slate-200 dark:border-white/10 transition-colors shrink-0 whitespace-nowrap cursor-pointer active:scale-95"
            title="Configure included accounts directly"
          >
            <Settings className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span>Configure</span>
          </button>
        </div>
      </div>
    </div>
  );
};
