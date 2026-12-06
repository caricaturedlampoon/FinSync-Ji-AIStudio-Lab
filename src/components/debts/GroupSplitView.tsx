import React, { useState, useMemo, useCallback, useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import { invitationInbox } from '../../services/invitationLinks';
import { useAppUI, useAppActions } from '../../context/AppContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { formatPaiseINR, type SharedGroup } from '../../types/groupExpense';
import { GroupDetailView } from './GroupDetailView';
import { JoinGroupView } from './JoinGroupView';
import { CreateGroupModal } from './CreateGroupModal';
import { DeleteGroupModal } from './DeleteGroupModal';
import { SyncGlobeBadge } from '../common/SyncGlobeBadge';
import { getStepsForTrack } from '../../config/liveTourSteps';
import { useRegisterSubscreen } from '../../navigation/NavigationContext';
import { GROUP_NOTIFICATION_NAVIGATION, peekGroupNotificationNavigation, takeGroupNotificationNavigation } from '../../services/groupExpenseNotifications';
import { CAPACITOR_APP_RESUMED, capacitorLifecycle } from '../../services/capacitorLifecycle';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import {
  X,
  Plus,
  Users,
  ChevronRight,
  Coins,
  ArrowLeft,
  Search,
  Archive,
  KeyRound,
  Info,
  Mail,
  Check,
  AlertTriangle,
  Sparkles,
  RefreshCw,
  WifiOff,
} from 'lucide-react';

interface GroupSplitViewProps {
  isModal?: boolean;
  onClose?: () => void;
}

export const GroupSplitView: React.FC<GroupSplitViewProps> = ({
  isModal = false,
  onClose,
}) => {
  const { activeTab, isLiveTourActive, liveTourState } = useAppUI();
  const { setActiveTab, setIsProfileModalOpen, showToast } = useAppActions();
  const {
    groupUser,
    isGroupAuthReady,
    registrationBlockReason,
    myGroups,
    multiDeviceDeletedGroups,
    isLoadingGroups,
    activeGroupId,
    setActiveGroupId,
    ensureGroupAuth,
    syncStatus,
    retrySyncFailures,
    pendingEmailInvites,
    suggestedGroups,
    isLoadingSuggestedGroups,
    refreshSuggestedGroups,
    joinSuggestedGroup,
    acceptEmailInvite,
    declineEmailInvite,
    removalNotices,
    dismissRemovalNotice,
  } = useGroupExpenseContext();

  const [groupViewMode, setGroupViewMode] = useState<'active' | 'archived'>('active');
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);
  const [deleteModalGroup, setDeleteModalGroup] = useState<SharedGroup | null>(null);
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);
  const [isManualJoinOpen, setIsManualJoinOpen] = useState(false);
  const pendingInvitation = useSyncExternalStore(invitationInbox.subscribe, invitationInbox.getSnapshot);
  const canShowInvitation = isModal || activeTab === 'split_expenses';
  const deliveredToken = canShowInvitation ? pendingInvitation : null;

  const [groupSearchQuery, setGroupSearchQuery] = useState('');
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );

  React.useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useRegisterSubscreen(
    Boolean(activeGroupId),
    'split_group_detail',
    'Group Expense Detail',
    () => setActiveGroupId(null)
  );
  const isTourCreateGroup = useMemo(() => {
    if (!liveTourState) return false;
    const step = getStepsForTrack(liveTourState.trackId)[liveTourState.stepIndex];
    return step?.modal === 'create_group';
  }, [liveTourState]);

  const wasTourCreateGroupRef = React.useRef(false);

  React.useEffect(() => {
    ensureGroupAuth().catch(() => {});
  }, [ensureGroupAuth]);

  React.useEffect(() => {
    let cancelled = false;
    let processing = false;
    const openPendingGroup = () => {
      if ((!isModal && activeTab !== 'split_expenses') || !groupUser?.uid || !isGroupAuthReady || registrationBlockReason
        || isLoadingGroups || processing || !capacitorLifecycle.isForeground()) return;
      const pending = peekGroupNotificationNavigation(groupUser.uid);
      if (!pending) return;
      const target = myGroups.find(group => group.id === pending.groupId
        && !group.isDeleted && !group.isTerminal && group.deletionStatus !== 'cleanup_complete');
      processing = true;
      void (async () => {
        try {
          const repo = getGlobalGroupRepository();
          await repo.initialize();
          if (cancelled || !capacitorLifecycle.isForeground()) return;
          // The roster can lag behind the local repository immediately after a
          // background resume. Use the validated local group as the navigation
          // target while preserving the same lifecycle and membership checks.
          const local = target ? undefined : await repo.getGroup(pending.groupId);
          if (cancelled || !capacitorLifecycle.isForeground()) return;
          const availableGroup = target ?? local;
          if (!availableGroup || availableGroup.deletedAt !== undefined || availableGroup.isTerminal
            || availableGroup.deletionStatus === 'cleanup_complete') {
            if (takeGroupNotificationNavigation(groupUser.uid, pending)) {
              showToast('That group is no longer available. Split Expenses is ready.', 'info');
            }
            return;
          }
          let cursor: string | undefined;
          let activeMember = false;
          do {
            const page = await repo.listMembers(availableGroup.id, { limit: 200, ...(cursor ? { cursor } : {}) });
            if (cancelled || !capacitorLifecycle.isForeground()) return;
            activeMember = page.items.some(member => member.status === 'active' && member.deletedAt === undefined
              && (member.accountUid === groupUser.uid || (groupUser.uid === 'user_me' && !member.accountUid)));
            cursor = page.nextCursor;
          } while (cursor && !activeMember);
          if (takeGroupNotificationNavigation(groupUser.uid, pending)) {
            if (activeMember) setActiveGroupId(availableGroup.id);
            else showToast('This group is no longer joined on the current account. Split Expenses is ready.', 'info');
          }
        } catch {
          // Keep the intent for a later workspace-ready pass when local state is still initializing.
        } finally {
          processing = false;
          if (!cancelled && peekGroupNotificationNavigation(groupUser.uid)?.expenseIds !== pending.expenseIds) openPendingGroup();
        }
      })();
    };
    window.addEventListener(GROUP_NOTIFICATION_NAVIGATION, openPendingGroup);
    window.addEventListener(CAPACITOR_APP_RESUMED, openPendingGroup);
    openPendingGroup();
    return () => {
      cancelled = true;
      window.removeEventListener(GROUP_NOTIFICATION_NAVIGATION, openPendingGroup);
      window.removeEventListener(CAPACITOR_APP_RESUMED, openPendingGroup);
    };
  }, [activeTab, isModal, groupUser?.uid, isGroupAuthReady, registrationBlockReason, isLoadingGroups, myGroups, setActiveGroupId, showToast]);

  React.useEffect(() => {
    if (isLiveTourActive) {
      setActiveGroupId(null);
      if (!isTourCreateGroup) {
        setIsCreateGroupOpen(false);
      }
      setIsManualJoinOpen(false);
    } else if (wasTourCreateGroupRef.current) {
      setIsCreateGroupOpen(false);
    }
    wasTourCreateGroupRef.current = isTourCreateGroup;
  }, [isLiveTourActive, isTourCreateGroup, setActiveGroupId]);

  const activeGroupsCount = useMemo(() => myGroups.filter((g) => !g.isArchived).length, [myGroups]);
  const archivedGroupsCount = useMemo(() => myGroups.filter((g) => g.isArchived).length, [myGroups]);

  const getGroupTotalSpent = (group: SharedGroup) => group.totalExpensesPaise;

  const totalSpentAll = useMemo(() => {
    return myGroups.reduce((sum, g) => sum + getGroupTotalSpent(g), 0);
  }, [myGroups]);

  const filteredGroups = useMemo(() => {
    return myGroups.filter((group) => {
      if (groupViewMode === 'active' && Boolean(group.isArchived)) return false;
      if (groupViewMode === 'archived' && !Boolean(group.isArchived)) return false;

      if (!groupSearchQuery.trim()) return true;
      const q = groupSearchQuery.toLowerCase().trim();
      return group.name.toLowerCase().includes(q);
    });
  }, [myGroups, groupSearchQuery, groupViewMode]);

  const handleCloseAll = () => {
    setActiveGroupId(null);
    if (isModal && onClose) {
      onClose();
    } else {
      setActiveTab('home');
    }
  };

  const outerContainerClass = isModal
    ? 'fixed inset-0 z-50 bg-white dark:bg-slate-900 flex flex-col h-screen w-screen overflow-hidden animate-in fade-in duration-150'
    : 'w-full max-w-4xl mx-auto flex flex-col bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-xs overflow-hidden min-h-[calc(100vh-11rem)] relative mb-16';

  const innerContainerClass = isModal
    ? 'w-full max-w-4xl mx-auto flex-1 flex flex-col h-full overflow-hidden relative'
    : 'w-full flex-1 flex flex-col overflow-hidden relative';

  const closeJoin = useCallback(() => {
    if (deliveredToken) invitationInbox.dismiss(deliveredToken);
    setIsManualJoinOpen(false);
  }, [deliveredToken]);
  const openJoinedGroup = useCallback((groupId: string) => {
    if (deliveredToken && invitationInbox.getSnapshot() !== deliveredToken) return;
    closeJoin();
    setActiveGroupId(groupId);
  }, [closeJoin, deliveredToken, setActiveGroupId]);
  const joinModal = (isManualJoinOpen || deliveredToken) && (
    <JoinGroupView
      key={deliveredToken ?? 'manual'}
      initialToken={deliveredToken ?? undefined}
      onCancel={closeJoin}
      onSuccess={openJoinedGroup}
    />
  );

  if (activeGroupId) {
    return (
      <div className={outerContainerClass}>
        <div className={innerContainerClass}>
          <GroupDetailView groupId={activeGroupId} onBack={() => setActiveGroupId(null)} />
          {joinModal}
        </div>
      </div>
    );
  }

  return (
    <div className={outerContainerClass}>
      <div className={innerContainerClass}>
        <div className="flex flex-col h-full">
          {/* Top Bar */}
          <div className={`flex items-center justify-between px-3 sm:px-5 ${isModal ? 'pb-3 pt-[calc(0.75rem+var(--safe-area-top,env(safe-area-inset-top,0px)))]' : 'py-3'} border-b border-slate-100 dark:border-slate-800 shrink-0 gap-2 bg-white dark:bg-slate-900 sticky top-0 z-10`}>
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={handleCloseAll}
                className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0 transition-colors"
                title={isModal ? 'Close' : 'Return to Home'}
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                  Split Expenses & Groups
                </h2>
              </div>
            </div>
          </div>

          {/* Content */}
          <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-4 pb-[calc(6rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]">
            {/* Summary Cards */}
            <div data-tour="split-summary-cards" className="grid grid-cols-2 gap-3.5">
              <div className="p-4 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200/80 dark:border-indigo-900/40 relative overflow-hidden">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">
                    Total Group Spending
                  </span>
                  <div className="w-7 h-7 rounded-lg bg-indigo-500/10 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                    <Coins className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-lg sm:text-xl font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums">
                  {formatPaiseINR(totalSpentAll)}
                </div>
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  {syncStatus.failedCount > 0
                    ? `${syncStatus.failedCount} sync error${syncStatus.failedCount === 1 ? '' : 's'} need attention`
                    : syncStatus.pendingCount > 0
                    ? `${syncStatus.pendingCount} pending change${syncStatus.pendingCount === 1 ? '' : 's'} queued`
                    : myGroups.some(g => g.publicationState === 'local_only')
                    ? 'Local & cloud ledgers'
                    : 'All shared groups synced'}
                </span>
              </div>

              <div className="p-4 rounded-2xl bg-purple-50/60 dark:bg-purple-950/20 border border-purple-200/80 dark:border-purple-900/40 relative overflow-hidden">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-400">
                    My Groups
                  </span>
                  <div className="w-7 h-7 rounded-lg bg-purple-500/10 flex items-center justify-center text-purple-600 dark:text-purple-400 shrink-0">
                    <Users className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-lg sm:text-xl font-extrabold text-purple-600 dark:text-purple-400 tabular-nums">
                  {myGroups.length}
                </div>
                <span className="text-[10px] text-slate-400 block mt-0.5">Active expense groups</span>
              </div>
            </div>

            {/* Action Buttons: Join Group & Create Group (Placed Above Active/Archived Groups & Search) */}
            <div data-tour="split-actions-bar" className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setIsManualJoinOpen(true)}
                className="py-3 px-4 bg-indigo-600 hover:bg-indigo-500 active:scale-98 text-white rounded-2xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-md shadow-indigo-600/20 transition-all cursor-pointer"
              >
                <KeyRound className="w-4 h-4 stroke-[2.5]" />
                <span>Join Group</span>
              </button>
              <button
                type="button"
                data-tour="split-create-group-btn"
                onClick={() => setIsCreateGroupOpen(true)}
                className="py-3 px-4 bg-emerald-600 hover:bg-emerald-500 active:scale-98 text-white rounded-2xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
              >
                <Plus className="w-4 h-4 stroke-[2.5]" />
                <span>Create Group</span>
              </button>
            </div>

            {!isOnline && (
              <div className="p-3 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-200">
                <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>
                  <strong>Offline mode:</strong> Changes save safely on this device and sync automatically once reconnected.
                </span>
              </div>
            )}

            {(() => {
              const conflictGroupsCount = Object.values(syncStatus.byGroup).filter(
                b => (b.conflictCount ?? 0) > 0 || b.detailedState === 'conflicted',
              ).length;
              if (syncStatus.pendingCount === 0 && syncStatus.failedCount === 0 && conflictGroupsCount === 0) {
                return null;
              }
              return (
                <div className={`p-3.5 rounded-2xl border flex items-start gap-2.5 text-xs ${
                  conflictGroupsCount > 0 || syncStatus.failedCount > 0
                    ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/60 text-rose-900 dark:text-rose-200'
                    : 'bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900/60 text-sky-900 dark:text-sky-200'
                }`}>
                  {conflictGroupsCount > 0 || syncStatus.failedCount > 0 ? (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                  ) : (
                    <RefreshCw className="w-4 h-4 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-bold">
                      {conflictGroupsCount > 0
                        ? `${conflictGroupsCount} group${conflictGroupsCount === 1 ? ' has' : 's have'} unresolved sync conflicts`
                        : syncStatus.failedCount > 0
                        ? `${syncStatus.failedCount} group change${syncStatus.failedCount === 1 ? '' : 's'} failed to sync`
                        : `${syncStatus.pendingCount} group change${syncStatus.pendingCount === 1 ? '' : 's'} waiting to sync`}
                    </p>
                    <p className="text-[11px] opacity-90 leading-snug">
                      {conflictGroupsCount > 0
                        ? 'Open the highlighted group to compare local and cloud changes before resolving.'
                        : syncStatus.failedCount > 0
                        ? 'Open the group header badge to retry or review remote lock restrictions.'
                        : 'Saved safely on your device; uploads automatically when connected and signed in.'}
                    </p>
                  </div>
                </div>
              );
            })()}

            {groupUser?.uid && groupUser.uid !== 'user_me' && registrationBlockReason && (
              <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-amber-950 dark:text-amber-100">
                      Complete Profile Registration for Shared Groups
                    </p>
                    <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5">
                      {registrationBlockReason} Local groups and personal finance continue working offline.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsProfileModalOpen(true)}
                  className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0 cursor-pointer"
                >
                  Complete Profile
                </button>
              </div>
            )}

            {removalNotices.length > 0 && (
              <div className="space-y-2">
                {removalNotices.map((notice) => {
                  const localGroup = myGroups.find((g) => g.id === notice.groupId);
                  return (
                    <div
                      key={notice.groupId}
                      className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-amber-950 dark:text-amber-100 truncate">
                            Removed from {notice.groupName || 'Expense Group'}
                          </p>
                          <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5">
                            Removed by {notice.removedByName || 'an active group member'}. Choose Keep Ledger (default) or Complete Deletion on this device; rejoin requires a fresh invite.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {localGroup && (
                          <button
                            type="button"
                            onClick={() => setDeleteModalGroup(localGroup)}
                            className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold cursor-pointer"
                          >
                            Choose Local Option
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void dismissRemovalNotice(notice.groupId)}
                          className="px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-[11px] font-bold cursor-pointer"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {pendingEmailInvites.length > 0 && (
              <div className="p-3.5 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900/60 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Mail className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-xs font-bold text-emerald-950 dark:text-emerald-100">
                    Pending Gmail Invitations ({pendingEmailInvites.length})
                  </span>
                </div>
                <div className="space-y-2">
                  {pendingEmailInvites.map((invite) => {
                    const isBusy = busyInviteId === invite.id;
                    return (
                      <div
                        key={invite.id}
                        className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200/80 dark:border-emerald-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {invite.groupName || 'Expense Group'}
                            </span>
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                              Not Joined
                            </span>
                            {invite.isReinvite && (
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                                Re-invite
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            Member slot: <strong className="text-slate-700 dark:text-slate-200">{invite.displayName}</strong> · Invited by {invite.invitedByName}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyInviteId(invite.id);
                              try {
                                await declineEmailInvite(invite.id);
                                showToast('Invitation declined', 'info');
                              } catch (err: any) {
                                showToast(err?.message || 'Failed to decline invitation', 'error');
                              } finally {
                                setBusyInviteId(null);
                              }
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                          >
                            Decline
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyInviteId(invite.id);
                              try {
                                const gid = await acceptEmailInvite(invite.id);
                                showToast(`Joined ${invite.groupName || 'group'}`, 'success');
                                setActiveGroupId(gid);
                              } catch (err: any) {
                                showToast(err?.message || 'Failed to accept invitation', 'error');
                              } finally {
                                setBusyInviteId(null);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>{isBusy ? 'Joining...' : 'Accept'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {groupUser?.uid && groupUser.uid !== 'user_me' && suggestedGroups.length > 0 && (
              <div className="p-3.5 rounded-2xl bg-indigo-50/80 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-900/60 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span className="text-xs font-bold text-indigo-950 dark:text-indigo-100">
                      Suggested Groups ({suggestedGroups.length})
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={isLoadingSuggestedGroups}
                    onClick={() => void refreshSuggestedGroups()}
                    className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${isLoadingSuggestedGroups ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>
                <div className="space-y-2">
                  {suggestedGroups.map((suggestion) => {
                    const busyKey = `suggest_${suggestion.groupId}`;
                    const isBusy = busyInviteId === busyKey;
                    return (
                      <div
                        key={suggestion.groupId}
                        className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200/80 dark:border-indigo-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {suggestion.groupName}
                            </span>
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                              Not Joined
                            </span>
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                              {suggestion.source === 'uid_index' ? 'Account Match' : 'Verified Gmail Invite'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {suggestion.source === 'uid_index'
                              ? 'Available to sync onto this device via your Google UID.'
                              : `Slot: ${suggestion.slotDisplayName || 'Member'} · Invited by ${suggestion.invitedByName || 'Group member'}`}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setBusyInviteId(busyKey);
                            try {
                              const gid = await joinSuggestedGroup(suggestion);
                              showToast(`Opened ${suggestion.groupName}`, 'success');
                              setActiveGroupId(gid);
                            } catch (err: any) {
                              showToast(err?.message || 'Could not open suggested group', 'error');
                            } finally {
                              setBusyInviteId(null);
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>{isBusy ? 'Opening...' : suggestion.source === 'uid_index' ? 'Sync Group' : 'Accept & Join'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {multiDeviceDeletedGroups.length > 0 && (
              <div className="p-3.5 rounded-2xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900/60 space-y-2">
                <div className="flex items-start gap-2">
                  <Info className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
                  <p className="text-xs font-bold text-sky-950 dark:text-sky-100">
                    Closed on another device using this Google account
                  </p>
                </div>
                <div className="space-y-1.5 pl-6">
                  {multiDeviceDeletedGroups.map((mGroup) => (
                    <div key={mGroup.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-sky-900 dark:text-sky-200 truncate">
                        {mGroup.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => setDeleteModalGroup(mGroup)}
                        className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] shrink-0 cursor-pointer"
                      >
                        Choose Local Option
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* View Mode Tabs & Search */}
            {(activeGroupsCount > 0 || archivedGroupsCount > 0) && (
              <div className="flex items-center gap-1.5 p-1 bg-slate-200/60 dark:bg-slate-800 rounded-xl text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setGroupViewMode('active')}
                  className={`flex-1 py-1.5 px-2 rounded-lg transition-all cursor-pointer ${
                    groupViewMode === 'active'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Active ({activeGroupsCount})
                </button>
                <button
                  type="button"
                  onClick={() => setGroupViewMode('archived')}
                  className={`flex-1 py-1.5 px-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1 ${
                    groupViewMode === 'archived'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>Archived ({archivedGroupsCount})</span>
                </button>
              </div>
            )}

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={groupSearchQuery}
                onChange={(e) => setGroupSearchQuery(e.target.value)}
                placeholder="Search groups by name..."
                className="w-full pl-9 pr-8 py-2 bg-slate-100 dark:bg-slate-800/80 border border-transparent focus:border-indigo-500 rounded-xl text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 outline-none transition-colors"
              />
              {groupSearchQuery && (
                <button
                  type="button"
                  onClick={() => setGroupSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Groups List */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Expense Groups ({filteredGroups.length})
                </span>
              </div>

              {isLoadingGroups ? (
                <div className="py-12 text-center flex flex-col items-center justify-center gap-3">
                  <div className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
                  <p className="text-xs text-slate-400 font-medium">Loading your expense groups...</p>
                </div>
              ) : filteredGroups.length === 0 ? (
                <div className="py-12 text-center space-y-3 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                  <Users className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                  <p className="text-xs font-semibold text-slate-500">
                    {groupSearchQuery
                      ? 'No groups match your search'
                      : groupViewMode === 'archived'
                      ? 'No archived groups'
                      : 'No expense groups created yet'}
                  </p>
                </div>
              ) : (
                filteredGroups.map((group) => {
                  const groupOutbox = syncStatus.byGroup[group.id];
                  const detailedState = groupOutbox?.detailedState ?? (
                    group.publicationState === 'local_only'
                      ? 'saved_locally'
                      : group.syncStatus === 'synced'
                      ? 'synchronized'
                      : 'pending_sync'
                  );
                  const globeStatus: 'synced' | 'pending' | 'failed' =
                    detailedState === 'rejected' || detailedState === 'temporarily_failed' || (groupOutbox?.failedCount ?? 0) > 0
                      ? 'failed'
                      : detailedState === 'synchronized'
                      ? 'synced'
                      : 'pending';
                  const isTerminalGroup = Boolean(
                    group.isTerminal ||
                    (group.deletionStatus && group.deletionStatus !== 'active'),
                  );

                  return (
                    <div
                      key={group.id}
                      onClick={() => setActiveGroupId(group.id)}
                      className="p-4 sm:p-4.5 rounded-2xl bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/80 border border-slate-200/90 dark:border-slate-800 cursor-pointer transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 group shadow-xs"
                    >
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        <div
                          className="w-11 h-11 rounded-2xl flex items-center justify-center overflow-hidden font-bold text-white text-sm shrink-0 mt-0.5 shadow-sm"
                          style={{ backgroundColor: group.avatarColor || '#059669' }}
                        >
                          {group.logoDataUrl
                            ? <img src={group.logoDataUrl} alt="" className="h-full w-full object-cover" />
                            : <Users className="w-5 h-5 text-white" />}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between sm:justify-start gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                                {group.name}
                              </h4>
                              <SyncGlobeBadge
                                status={globeStatus}
                                detailedState={detailedState}
                                onSync={() => retrySyncFailures(group.id)}
                                title={
                                  (detailedState === 'rejected' || detailedState === 'temporarily_failed') && groupOutbox?.lastError
                                    ? `Sync error: ${groupOutbox.lastError} (Tap to retry)`
                                    : undefined
                                }
                              />
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <span className="px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-semibold text-[11px] border border-indigo-200/60 dark:border-indigo-800/60">
                              {group.memberIds?.length || group.memberCount || group.memberUIDs?.length || 1} members
                            </span>
                            <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-semibold text-[11px] font-mono border border-emerald-200/60 dark:border-emerald-800/60">
                              Spent: {formatPaiseINR(getGroupTotalSpent(group))}
                            </span>
                            {isTerminalGroup ? (
                              <span className="px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold text-[11px] border border-amber-200/70 dark:border-amber-800/60">
                                Closed
                              </span>
                            ) : groupUser?.uid &&
                              groupUser.uid !== 'user_me' &&
                              (group.departedMemberUIDs?.includes(groupUser.uid) ||
                                group.cloudDeletedMemberUIDs?.includes(groupUser.uid)) ? (
                              <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold text-[11px] border border-slate-200 dark:border-slate-700">
                                Not Joined
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold text-[11px] border border-emerald-500/20">
                                Active
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="hidden sm:flex items-center gap-3 shrink-0 text-right">
                        <div>
                          <div className="text-sm sm:text-base font-extrabold tabular-nums whitespace-nowrap text-slate-900 dark:text-white">
                            {formatPaiseINR(getGroupTotalSpent(group))}
                          </div>
                          <span className="text-[10px] text-slate-400 block font-medium">Total group spend</span>
                        </div>
                        <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600 group-hover:text-indigo-500 group-hover:translate-x-0.5 transition-all shrink-0" />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {joinModal}

      {/* Create Group Modal (with Debt contact linking) */}
      <CreateGroupModal
        isOpen={isCreateGroupOpen || isTourCreateGroup}
        onClose={() => setIsCreateGroupOpen(false)}
        onGroupCreated={(newGroupId) => setActiveGroupId(newGroupId)}
      />

      <DeleteGroupModal
        group={deleteModalGroup}
        isOpen={Boolean(deleteModalGroup)}
        onClose={() => setDeleteModalGroup(null)}
        onDeleted={() => setDeleteModalGroup(null)}
        platform={Capacitor.isNativePlatform() ? 'android' : 'web'}
      />
    </div>
  );
};
