import React from 'react';
import { ArrowUpDown, Check, X } from 'lucide-react';

export interface SortOption<T extends string> {
  id: T;
  label: string;
}

interface SortOptionsDialogProps<T extends string> {
  isOpen: boolean;
  value: T;
  options: readonly SortOption<T>[];
  onChange: (value: T) => void;
  onClose: () => void;
  title?: string;
}

export function SortOptionsDialog<T extends string>({
  isOpen,
  value,
  options,
  onChange,
  onClose,
  title = 'Sort Transactions',
}: SortOptionsDialogProps<T>) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[250] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-2xl space-y-4"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ArrowUpDown className="w-4 h-4 text-purple-600" />
            {title}
          </h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label={`Close ${title.toLowerCase()} dialog`}>
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="space-y-2">
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                onChange(option.id);
                onClose();
              }}
              className={`w-full py-2.5 px-3.5 rounded-xl text-xs font-semibold border text-left flex items-center justify-between ${value === option.id
                ? 'bg-purple-50 dark:bg-purple-950/50 border-purple-500 text-purple-700 dark:text-purple-300 font-bold'
                : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              {option.label}
              {value === option.id && <Check className="w-4 h-4 text-purple-600" />}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
