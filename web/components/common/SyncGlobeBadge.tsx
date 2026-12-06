import React, { useState, useSyncExternalStore } from 'react';
import { Globe, AlertTriangle } from 'lucide-react';
import { useSplitWeb } from '../../context/SplitWebContext';
import type { ProcessOutboxResult } from '@src/services/firebase/outboxWorker';
import { DETAILED_SYNC_LABELS, type DetailedSyncState } from '@src/types/groupExpense';

function subscribeToConnectivity(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine;

export type GlobeSyncStatus = 'synced' | 'pending' | 'failed';

interface SyncGlobeBadgeProps {
  status?: GlobeSyncStatus;
  detailedState?: DetailedSyncState;
  onSync?: () => Promise<ProcessOutboxResult | void> | void;
  title?: string;
}

export const SyncGlobeBadge: React.FC<SyncGlobeBadgeProps> = ({
  status = 'pending',
  detailedState,
  onSync,
  title,
}) => {
  const { showToast } = useSplitWeb();
  const [isSpinning, setIsSpinning] = useState(false);
  const online = useSyncExternalStore(subscribeToConnectivity, isOnline, () => true);

  const effectiveState: DetailedSyncState =
    detailedState ??
    (status === 'synced'
      ? 'synchronized'
      : status === 'failed'
      ? 'rejected'
      : 'pending_sync');

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isSpinning) return;
    if (!onSync) {
      showToast('Cloud sync is unavailable right now.', 'error');
      return;
    }

    setIsSpinning(true);
    try {
      const result = await onSync();
      if (result && typeof result === 'object' && 'ok' in result) {
        if (result.ok) {
          showToast(result.message || 'Cloud sync completed!', 'success');
        } else if (result.reason === 'offline' || result.reason === 'unauthenticated' || result.reason === 'local_only') {
          showToast(result.message, 'info');
        } else {
          showToast(result.message || 'Cloud sync incomplete.', 'error');
        }
      } else {
        showToast('Cloud sync check completed.', 'info');
      }
    } catch (err: any) {
      showToast(err?.message || 'Cloud sync failed.', 'error');
    } finally {
      setIsSpinning(false);
    }
  };

  const offline = !online && effectiveState !== 'conflicted';
  const colorClass = (() => {
    if (offline) return 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700';
    switch (effectiveState) {
      case 'synchronized':
        return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-950/80';
      case 'saved_locally':
        return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700';
      case 'synchronizing':
        return 'bg-sky-50 dark:bg-sky-950/50 text-sky-600 dark:text-sky-400 border-sky-200 dark:border-sky-800 hover:bg-sky-100 dark:hover:bg-sky-950/80';
      case 'temporarily_failed':
        return 'bg-orange-50 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400 border-orange-200 dark:border-orange-800 hover:bg-orange-100 dark:hover:bg-orange-950/80';
      case 'rejected':
        return 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-950/80';
      case 'conflicted':
        return 'bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800 hover:bg-purple-100 dark:hover:bg-purple-950/80';
      case 'pending_sync':
      default:
        return 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800 hover:bg-amber-100 dark:hover:bg-amber-950/80';
    }
  })();

  const label = DETAILED_SYNC_LABELS[effectiveState];
  const defaultTitle = offline ? 'Offline (Cloud sync resumes when connected)' : isSpinning
    ? 'Synchronizing…'
    : effectiveState === 'synchronized'
    ? `${label} (Tap to sync now)`
    : effectiveState === 'saved_locally'
    ? `${label} (Not shared to cloud yet)`
    : effectiveState === 'conflicted'
    ? `${label} (Resolve conflict in group details)`
    : effectiveState === 'rejected' || effectiveState === 'temporarily_failed'
    ? `${label} (Tap to retry)`
    : `${label} (Tap to sync now)`;

  const showActiveSpin = !offline && (isSpinning || effectiveState === 'synchronizing');
  const displayTitle = offline || effectiveState === 'conflicted' ? defaultTitle : title || defaultTitle;

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isSpinning}
      aria-busy={showActiveSpin}
      title={displayTitle}
      data-sync-state={offline ? 'offline' : effectiveState}
      className={`p-1.5 rounded-full transition-colors cursor-pointer disabled:cursor-wait flex items-center justify-center border ${colorClass}`}
      aria-label={displayTitle}
    >
      {effectiveState === 'conflicted' ? (
        <AlertTriangle className="w-3.5 h-3.5" />
      ) : (
        <Globe className={`w-3.5 h-3.5 ${showActiveSpin ? 'animate-spin' : ''}`} />
      )}
    </button>
  );
};

