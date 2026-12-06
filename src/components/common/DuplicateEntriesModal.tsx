import React from 'react';
import { X, ShieldAlert, CheckCircle2 } from 'lucide-react';
import { Transaction } from '../../types';
import { formatINR, formatDate } from '../../utils/formatters';
import { useRegisterOverlay } from '../../navigation/NavigationContext';

export interface DuplicateEntryItem {
  incoming: Transaction;
  matchedExisting?: Transaction;
  matchedExistingNote?: string;
}

interface DuplicateEntriesModalProps {
  isOpen: boolean;
  duplicates: DuplicateEntryItem[];
  onClose: () => void;
  onSkipDuplicates: () => void;
  onImportAll: () => void;
}

export const DuplicateEntriesModal: React.FC<DuplicateEntriesModalProps> = ({
  isOpen,
  duplicates,
  onClose,
  onSkipDuplicates,
  onImportAll,
}) => {
  useRegisterOverlay(isOpen, 'duplicate_entries_modal', 'Duplicate Transactions', onClose);

  if (!isOpen || duplicates.length === 0) return null;

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 backdrop-blur-md px-4 pt-[calc(1rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] animate-in fade-in duration-200">
      <div className="w-full max-w-xl rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[min(85vh,calc(100dvh-2rem-var(--safe-area-top,0px)-var(--safe-area-bottom,0px)))]">
        {/* Header */}
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0 bg-amber-500/10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-black text-slate-900 dark:text-white">
                Duplicate Transactions Detected ({duplicates.length})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Compare incoming CSV rows side-by-side with your existing ledger records.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Side-by-Side Comparison List */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1 divide-y divide-slate-100 dark:divide-slate-800">
          {duplicates.map((item, index) => {
            const incoming = item.incoming;
            const original = item.matchedExisting;
            const isExpense = incoming.type === 'expense';

            return (
              <div key={index} className="pt-4 first:pt-0 space-y-2 text-xs">
                <div className="flex items-center justify-between text-[11px] font-bold text-amber-600 dark:text-amber-400">
                  <span>Match Pair #{index + 1}</span>
                  <span className="font-mono">{formatDate(incoming.date)} · {incoming.categoryName}</span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  {/* Incoming CSV Card */}
                  <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[9px] font-extrabold uppercase text-amber-700 dark:text-amber-300">
                        Incoming CSV Row
                      </span>
                      <span className="text-[9px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300 font-bold uppercase">
                        New
                      </span>
                    </div>
                    <div className="font-bold text-slate-900 dark:text-white truncate text-xs">
                      {incoming.note || incoming.categoryName}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">
                      {incoming.fromAccountName}
                    </div>
                    <div className={`font-mono font-black text-sm ${isExpense ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                      {isExpense ? '-' : '+'}{formatINR(incoming.amount)}
                    </div>
                  </div>

                  {/* Original Existing Card */}
                  <div className="p-3.5 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[9px] font-extrabold uppercase text-slate-500">
                        Original in Ledger
                      </span>
                      <span className="text-[9px] px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold uppercase">
                        Existing
                      </span>
                    </div>
                    <div className="font-bold text-slate-900 dark:text-white truncate text-xs">
                      {original ? (original.note || original.categoryName) : 'Existing Record'}
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">
                      {original ? original.fromAccountName : 'Ledger Account'}
                    </div>
                    <div className="font-mono font-black text-sm text-slate-800 dark:text-slate-200">
                      {original ? formatINR(original.amount) : '—'}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer Actions */}
        <div className="p-5 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={onSkipDuplicates}
            className="w-full sm:w-auto px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md flex items-center justify-center gap-1.5 cursor-pointer transition-all"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>Skip Duplicates & Import New Only</span>
          </button>
          <button
            type="button"
            onClick={onImportAll}
            className="w-full sm:w-auto px-4 py-3 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 text-slate-700 dark:text-slate-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all"
          >
            <span>Force Import All (Allow Duplicates)</span>
          </button>
        </div>
      </div>
    </div>
  );
};
