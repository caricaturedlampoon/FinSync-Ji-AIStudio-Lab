import React from 'react';
import { useSplitWeb } from '../../context/SplitWebContext';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useSplitWeb();

  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-[calc(4.5rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] sm:top-[calc(5rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-70 flex flex-col gap-2.5 pointer-events-none px-2 sm:px-0">
      {toasts.map((toast) => {
        const isSuccess = toast.type === 'success';
        const isError = toast.type === 'error';

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-start gap-3 p-4 rounded-2xl border shadow-xl backdrop-blur-lg transition-all animate-in slide-in-from-top-2 ${
              isSuccess
                ? 'bg-emerald-950/95 border-emerald-600/60 text-emerald-100 shadow-emerald-950/30'
                : isError
                ? 'bg-rose-950/95 border-rose-600/60 text-rose-100 shadow-rose-950/30'
                : 'bg-slate-900/95 border-slate-700/60 text-slate-100 shadow-slate-950/30'
            }`}
          >
            <div className="shrink-0 mt-0.5">
              {isSuccess && <CheckCircle2 className="w-5 h-5 text-emerald-400" />}
              {isError && <AlertCircle className="w-5 h-5 text-rose-400" />}
              {!isSuccess && !isError && <Info className="w-5 h-5 text-sky-400" />}
            </div>
            <div className="flex-1 text-sm font-semibold leading-relaxed">{toast.message}</div>
            <button
              onClick={() => dismissToast(toast.id)}
              className="shrink-0 p-1.5 rounded-lg text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
