import React, { useMemo, useState } from 'react';
import { ArrowUpDown, Calendar, Check, ChevronRight, Search, SlidersHorizontal, X } from 'lucide-react';
import { MaterialDatePickerDialog } from './MaterialDatePickerDialog';
import { SortOptionsDialog } from './SortOptionsDialog';
import { toInputDate } from '../../utils/formatters';
import type { TimelineFilter } from '../../utils/transactionList';

export type HistorySort = 'newest' | 'oldest' | 'highest' | 'lowest';
export type HistoryOption = { id: string; label: string };
export type HistoryFilterState = {
  timeline: TimelineFilter;
  from: string;
  to: string;
  type: string;
  memberId?: string;
};

export interface TransactionHistoryControlsProps {
  query: string;
  onQueryChange: (value: string) => void;
  filters: HistoryFilterState;
  onFiltersChange: (next: Partial<HistoryFilterState>) => void;
  onReset: () => void;
  typeOptions: HistoryOption[];
  memberOptions?: HistoryOption[];
  sort: HistorySort;
  onSortChange: (sort: HistorySort) => void;
  filteredCount: number;
  totalCount: number;
  className?: string;
  datePickerComponent?: React.ComponentType<{ isOpen: boolean; onClose: () => void; onSelect: (date: Date, formattedString: string) => void; initialDate?: Date | string; title?: string }>;
}

const formatDisplayDate = (value: string) => {
  if (!value) return 'Select date';
  const [year, month, day] = value.split('-');
  return year && month && day ? `${day}/${month}/${year}` : 'Select date';
};

export const TransactionHistoryControls: React.FC<TransactionHistoryControlsProps> = ({
  query,
  onQueryChange,
  filters,
  onFiltersChange,
  onReset,
  typeOptions,
  memberOptions = [],
  sort,
  onSortChange,
  filteredCount,
  totalCount,
  className = '',
  datePickerComponent: DatePicker = MaterialDatePickerDialog,
}) => {
  const [filterOpen, setFilterOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [dateTarget, setDateTarget] = useState<'from' | 'to' | null>(null);
  const activeFilterCount = useMemo(() => (
    Number(filters.type !== 'all') + Number(Boolean(filters.memberId)) + Number(filters.timeline !== 'all')
  ), [filters]);
  const sortLabel = sort === 'newest' ? 'Newest first' : sort === 'oldest' ? 'Oldest first' : sort === 'highest' ? 'Highest amount' : 'Lowest amount';
  const selectedType = typeOptions.find((option) => option.id === filters.type)?.label || 'All types';
  const selectedMember = memberOptions.find((option) => option.id === filters.memberId)?.label;
  const timelineLabel = filters.timeline === 'all' ? '' : filters.timeline === 'week' ? 'This week' : filters.timeline === 'month' ? 'This month' : filters.timeline === 'year' ? 'This year' : filters.timeline === 'custom' ? 'Custom dates' : filters.timeline.startsWith('month_') ? 'Month' : 'Year';
  const extendedTimelineOptions = useMemo(() => {
    const now = new Date();
    const months = Array.from({ length: 8 }, (_, index) => {
      const date = new Date(now.getFullYear(), now.getMonth() - index, 1);
      return { id: `month_${date.getFullYear()}_${String(date.getMonth() + 1).padStart(2, '0')}` as TimelineFilter, label: date.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) };
    });
    const years = Array.from({ length: 5 }, (_, index) => {
      const year = now.getFullYear() - index;
      return { id: `year_${year}` as TimelineFilter, label: String(year) };
    });
    return { months, years };
  }, []);

  const chooseDate = (date: Date) => {
    if (!dateTarget) return;
    onFiltersChange({ [dateTarget]: toInputDate(date), timeline: 'custom' });
    setDateTarget(null);
  };

  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search transactions"
            className="w-full min-h-[40px] pl-9 pr-9 py-2 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-emerald-500"
            aria-label="Search transactions"
          />
          {query && <button type="button" onClick={() => onQueryChange('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Clear transaction search"><X className="w-3.5 h-3.5" /></button>}
        </div>
        <button type="button" onClick={() => setFilterOpen(true)} className={`relative min-h-[40px] min-w-[40px] p-2.5 rounded-2xl border transition-colors cursor-pointer ${activeFilterCount ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30'}`} aria-label="Filter transactions" title="Filter transactions">
          <SlidersHorizontal className="w-4 h-4" />
          {activeFilterCount > 0 && <span className="absolute -right-1 -top-1 w-4 h-4 rounded-full bg-emerald-600 text-white text-[9px] font-black flex items-center justify-center">{activeFilterCount}</span>}
        </button>
        <button type="button" onClick={() => setSortOpen(true)} className={`relative min-h-[40px] min-w-[40px] p-2.5 rounded-2xl border transition-colors cursor-pointer ${sort !== 'newest' ? 'bg-purple-50 dark:bg-purple-950/40 border-purple-400 dark:border-purple-700 text-purple-700 dark:text-purple-300' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950/30'}`} aria-label="Sort transactions" title="Sort transactions">
          <ArrowUpDown className="w-4 h-4" />
          {sort !== 'newest' && <span className="absolute -right-1 -top-1 w-2.5 h-2.5 rounded-full bg-purple-600" />}
        </button>
      </div>
      {(query || activeFilterCount > 0 || sort !== 'newest') && <div className="flex items-center gap-1.5 min-h-[18px] overflow-x-auto no-scrollbar text-[11px] text-slate-500 dark:text-slate-400">
        <span className="shrink-0">Showing {filteredCount} of {totalCount}</span>
        {activeFilterCount > 0 && <span className="shrink-0">· {selectedType}{selectedMember ? ` · ${selectedMember}` : ''}{timelineLabel ? ` · ${timelineLabel}` : ''}</span>}
        {sort !== 'newest' && <span className="shrink-0">· {sortLabel}</span>}
        <button type="button" onClick={onReset} className="shrink-0 ml-auto font-bold text-emerald-600 dark:text-emerald-400 hover:underline">Clear all</button>
      </div>}

      {filterOpen && <div className="fixed inset-0 z-[250] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={() => setFilterOpen(false)}>
        <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-2xl space-y-5" role="dialog" aria-modal="true" aria-label="Filter Transactions" onClick={(event) => event.stopPropagation()}>
          <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800"><h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2"><SlidersHorizontal className="w-4 h-4 text-emerald-600" />Filter Transactions</h3><button type="button" onClick={() => setFilterOpen(false)} className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close filter dialog"><X className="w-5 h-5" /></button></div>
          <section className="space-y-2"><div className="flex items-center justify-between"><label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">Timeline</label><button type="button" onClick={() => setTimelineOpen(true)} className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1">More Timeline Options<ChevronRight className="w-3.5 h-3.5" /></button></div>
            <div className="grid grid-cols-2 gap-2">{([{ id: 'all', label: 'All Time' }, { id: 'week', label: 'This Week' }, { id: 'month', label: 'This Month' }, { id: 'year', label: 'This Year' }] as const).map((option) => <button key={option.id} type="button" onClick={() => onFiltersChange({ timeline: option.id })} className={`py-2.5 px-3 rounded-xl text-xs font-semibold border text-left flex items-center justify-between ${filters.timeline === option.id ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}>{option.label}{filters.timeline === option.id && <Check className="w-3.5 h-3.5" />}</button>)}</div>
            {filters.timeline === 'custom' && <div className="grid grid-cols-2 gap-2 pt-1"><button type="button" onClick={() => setDateTarget('from')} className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-left text-xs text-slate-700 dark:text-slate-200"><span className="block text-[10px] uppercase tracking-wider text-slate-400">From</span>{formatDisplayDate(filters.from)}</button><button type="button" onClick={() => setDateTarget('to')} className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-left text-xs text-slate-700 dark:text-slate-200"><span className="block text-[10px] uppercase tracking-wider text-slate-400">To</span>{formatDisplayDate(filters.to)}</button></div>}
          </section>
          <section className="space-y-2"><label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">Transaction Type</label><div className="grid grid-cols-2 gap-2">{typeOptions.map((option) => <button key={option.id} type="button" onClick={() => onFiltersChange({ type: option.id })} className={`py-2.5 px-3 rounded-xl text-xs font-semibold border text-left flex items-center justify-between ${filters.type === option.id ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}>{option.label}{filters.type === option.id && <Check className="w-3.5 h-3.5" />}</button>)}</div></section>
          {memberOptions.length > 0 && <section className="space-y-2"><label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">Member</label><div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => onFiltersChange({ memberId: '' })} className={`py-2.5 px-3 rounded-xl text-xs font-semibold border text-left flex items-center justify-between ${!filters.memberId ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}>All Members{!filters.memberId && <Check className="w-3.5 h-3.5" />}</button>{memberOptions.map((option) => <button key={option.id} type="button" onClick={() => onFiltersChange({ memberId: option.id })} className={`py-2.5 px-3 rounded-xl text-xs font-semibold border text-left truncate flex items-center justify-between ${filters.memberId === option.id ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-700 dark:text-emerald-300 font-bold' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}>{option.label}{filters.memberId === option.id && <Check className="w-3.5 h-3.5 shrink-0" />}</button>)}</div></section>}
          <div className="pt-2 flex items-center justify-end gap-2"><button type="button" onClick={onReset} className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800">Reset All</button><button type="button" onClick={() => setFilterOpen(false)} className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-md">Apply Filters</button></div>
        </div>
      </div>}

      <SortOptionsDialog
        isOpen={sortOpen}
        value={sort}
        options={[
          { id: 'newest', label: 'Date (Newest First)' },
          { id: 'oldest', label: 'Date (Oldest First)' },
          { id: 'highest', label: 'Amount (Highest First)' },
          { id: 'lowest', label: 'Amount (Lowest First)' },
        ]}
        onChange={onSortChange}
        onClose={() => setSortOpen(false)}
      />
      {timelineOpen && <div className="fixed inset-0 z-[255] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={() => setTimelineOpen(false)}><div className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-2xl space-y-4" role="dialog" aria-modal="true" aria-label="More Timeline Options" onClick={(event) => event.stopPropagation()}><div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800"><h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2"><Calendar className="w-4 h-4 text-emerald-600" />Select Timeline</h3><button type="button" onClick={() => setTimelineOpen(false)} className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Close timeline dialog"><X className="w-5 h-5" /></button></div><section><span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block mb-2">Past 8 Months</span><div className="grid grid-cols-4 sm:grid-cols-5 gap-2">{extendedTimelineOptions.months.map((option) => <button key={option.id} type="button" onClick={() => { onFiltersChange({ timeline: option.id }); setTimelineOpen(false); }} className={`py-2 px-1 rounded-xl text-xs font-bold border ${filters.timeline === option.id ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-700 dark:text-emerald-300' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}>{option.label}</button>)}</div></section><section><span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 block mb-2">Past 5 Years</span><div className="grid grid-cols-4 sm:grid-cols-5 gap-2">{extendedTimelineOptions.years.map((option) => <button key={option.id} type="button" onClick={() => { onFiltersChange({ timeline: option.id }); setTimelineOpen(false); }} className={`py-2 px-1 rounded-xl text-xs font-bold border ${filters.timeline === option.id ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-700 dark:text-emerald-300' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}>{option.label}</button>)}</div></section><button type="button" onClick={() => { onFiltersChange({ timeline: 'custom' }); setTimelineOpen(false); setDateTarget('from'); }} className={`w-full py-2.5 px-3 rounded-xl text-xs font-bold border text-left flex items-center justify-between ${filters.timeline === 'custom' ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-700 dark:text-emerald-300' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'}`}>Custom date range<ChevronRight className="w-3.5 h-3.5" /></button><div className="flex justify-end"><button type="button" onClick={() => setTimelineOpen(false)} className="px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold">Done</button></div></div></div>}
      <DatePicker isOpen={Boolean(dateTarget)} onClose={() => setDateTarget(null)} onSelect={chooseDate} initialDate={dateTarget === 'from' ? filters.from : filters.to} title="Select date" />
    </div>
  );
};
