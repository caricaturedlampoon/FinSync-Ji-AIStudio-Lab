import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  Users,
  Plus,
  KeyRound,
  Search,
  Archive,
  Trash2,
  RotateCcw,
  Loader2,
  Sun,
  Moon,
  LogIn,
  LogOut,
  RefreshCw,
  ArrowLeft,
  ChevronRight,
  Coins,
  X,
  AlertTriangle,
  Check,
  Mail,
  Sparkles,
} from 'lucide-react';
import { GroupExpenseProvider, useGroupExpenseContext } from '../context/GroupExpenseContext';
import { useSplitWeb, useRegisterWebOverlay } from '../context/SplitWebContext';
import { formatPaiseINR, type SharedGroup } from '@src/types/groupExpense';
import { GroupDetailView } from '../components/debts/GroupDetailView';
import { CreateGroupModal } from '../components/debts/CreateGroupModal';
import { JoinGroupView } from '../components/debts/JoinGroupView';
import { SyncGlobeBadge } from '../components/common/SyncGlobeBadge';
import { HtmlReportViewerModal } from '../components/common/HtmlReportViewerModal';
import { invitationInbox } from '@src/services/invitationLinks';
import { ACCOUNT_DELETION_REQUEST_URL } from '@src/services/firebase/accountLifecycle';
import { signOutGroupAuth } from '@src/services/firebase/authService';
import { getCurrentUID } from '@src/services/firebase/authService';
import { getGlobalGroupRepository } from '@src/groupExpenseRepository/indexedDbRepository';
import { signInWithGoogle } from '../services/firebase/browserGoogleAuth';
import { RegistrationForm } from '../components/profile/RegistrationForm';
import { getRuntimeFirebaseEnvironment } from '@src/services/firebase/firebaseEnvironment';
import { navigateTo, type WebRouteMatch } from '../utils/webRoutes';

interface SplitAppRootProps {
  routeMatch: WebRouteMatch;
}

const SplitWorkspaceContent: React.FC<SplitAppRootProps> = ({ routeMatch }) => {
  const { theme, toggleTheme, showToast } = useSplitWeb();
  const {
    groupUser,
    isGroupAuthReady,
    myGroups,
    deletedGroups,
    isLoadingGroups,
    activeGroupId,
    setActiveGroupId,
    restoreGroup,
    hardDeleteGroupPermanently,
    syncStatus,
    retrySyncFailures,
    isMigrated,
    migrationError,
    registrationBlockReason,
    pendingEmailInvites,
    suggestedGroups,
    isLoadingSuggestedGroups,
    refreshSuggestedGroups,
    joinSuggestedGroup,
    refreshGroups,
    acceptEmailInvite,
    declineEmailInvite,
  } = useGroupExpenseContext();

  const firebaseEnv = useMemo(() => getRuntimeFirebaseEnvironment(), []);
  const pendingInboxToken = useSyncExternalStore(invitationInbox.subscribe, invitationInbox.getSnapshot);

  const [groupViewMode, setGroupViewMode] = useState<'active' | 'archived' | 'deleted'>('active');
  const [groupSearchQuery, setGroupSearchQuery] = useState('');
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);
  const [isManualJoinOpen, setIsManualJoinOpen] = useState(false);
  const [busyDeletedGroupId, setBusyDeletedGroupId] = useState<string | null>(null);
  const [confirmHardDeleteId, setConfirmHardDeleteId] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [registrationUid, setRegistrationUid] = useState<string | null>(null);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetInput, setResetInput] = useState('');
  const [resetBusy, setResetBusy] = useState(false);

  useEffect(() => {
    if (!isAccountMenuOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsAccountMenuOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isAccountMenuOpen]);

  // Sync URL -> activeGroupId cleanly without pushing loops
  const routeGroupId = routeMatch.route === 'split_group_detail' ? routeMatch.groupId : null;
  const routeJoinCredential = routeMatch.route === 'split_join' ? routeMatch.joinCredential : undefined;
  const isRouteJoinOpen = routeMatch.route === 'split_join';

  useEffect(() => {
    if (routeGroupId && activeGroupId !== routeGroupId) {
      setActiveGroupId(routeGroupId);
    } else if (!routeGroupId && (routeMatch.route === 'split' || routeMatch.route === 'split_groups') && activeGroupId !== null) {
      setActiveGroupId(null);
    }
  }, [routeGroupId, routeMatch.route, activeGroupId, setActiveGroupId]);

  const activeJoinToken = isRouteJoinOpen
    ? routeJoinCredential
    : !isManualJoinOpen
    ? pendingInboxToken ?? undefined
    : undefined;
  const isJoinModalOpen = isRouteJoinOpen || isManualJoinOpen || Boolean(pendingInboxToken);

  const closeJoinModal = () => {
    if (pendingInboxToken && !isRouteJoinOpen && !isManualJoinOpen) {
      invitationInbox.dismiss(pendingInboxToken);
    }
    setIsManualJoinOpen(false);
    if (isRouteJoinOpen) {
      navigateTo('/split');
    }
  };

  useRegisterWebOverlay(isJoinModalOpen, 'split_join_overlay', 'Join Group', closeJoinModal);
  useRegisterWebOverlay(Boolean(confirmHardDeleteId), 'split_purge_confirm_overlay', 'Confirm Delete', () => setConfirmHardDeleteId(null));
  useRegisterWebOverlay(resetConfirmOpen, 'split_reset_to_zero', 'Reset to Zero', () => { if (!resetBusy) setResetConfirmOpen(false); });

  const handleResetToZero = async () => {
    if (resetBusy || resetInput.trim().toUpperCase() !== 'RESET') return;
    const uid = groupUser?.uid ?? 'user_me';
    if ((getCurrentUID() ?? 'user_me') !== uid) {
      showToast('The signed-in account changed. Reopen Reset to Zero.', 'error');
      return;
    }
    setResetBusy(true);
    try {
      const cleared = await getGlobalGroupRepository().purgeUnpublishedGroupsForReset(uid);
      if ((getCurrentUID() ?? 'user_me') !== uid) throw new Error('The signed-in account changed during reset.');
      setActiveGroupId(null);
      await refreshGroups();
      navigateTo('/split/groups');
      setResetConfirmOpen(false);
      setResetInput('');
      showToast(`Reset local workspace: ${cleared.length} unpublished group${cleared.length === 1 ? '' : 's'} cleared. Shared groups remain available.`, 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Reset to Zero could not finish.', 'error');
    } finally {
      setResetBusy(false);
    }
  };

  const isSignedInWithGoogle = Boolean(
    groupUser &&
      groupUser.uid !== 'user_me' &&
      groupUser.emailVerified && groupUser.providerData?.some((p) => p.providerId === 'google.com')
  );

  const handleSignIn = async (switchAccount = false) => {
    setIsAccountMenuOpen(false);
    setAuthBusy(true);
    try {
      const user = await signInWithGoogle({ switchAccount });
      showToast(`Signed in as ${user.displayName}`, 'success');
    } catch (err: any) {
      if (err?.isRedirecting) {
        showToast('Redirecting to Google Sign-In...', 'info');
      } else if (err?.isCancelled) {
        showToast(err.message, 'info');
      } else {
        showToast(err?.message || 'Google Sign-In unavailable', 'error');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setRegistrationUid(null);
    setIsAccountMenuOpen(false);
    setAuthBusy(true);
    try {
      await signOutGroupAuth();
      setActiveGroupId(null);
      if (routeMatch.route === 'split_group_detail') {
        navigateTo('/split');
      }
      showToast('Signed out from Google account', 'info');
    } catch (err: any) {
      showToast(err?.message || 'Failed to sign out', 'error');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSelectGroup = (groupId: string) => {
    setActiveGroupId(groupId);
    navigateTo(`/split/groups/${encodeURIComponent(groupId)}`);
  };

  const handleBackToList = () => {
    setActiveGroupId(null);
    navigateTo('/split/groups');
  };

  const handleJoinedGroup = useCallback((groupId: string) => {
    if (pendingInboxToken) invitationInbox.dismiss(pendingInboxToken);
    setIsManualJoinOpen(false);
    setActiveGroupId(groupId);
    navigateTo('/split/groups/' + encodeURIComponent(groupId), isRouteJoinOpen);
  }, [pendingInboxToken, setActiveGroupId, isRouteJoinOpen]);

  const activeGroupsCount = useMemo(() => myGroups.filter((g) => !g.isArchived).length, [myGroups]);
  const archivedGroupsCount = useMemo(() => myGroups.filter((g) => g.isArchived).length, [myGroups]);
  const totalSpentAll = useMemo(() => myGroups.reduce((sum, g) => sum + g.totalExpensesPaise, 0), [myGroups]);

  const filteredGroups = useMemo(() => {
    const source = groupViewMode === 'deleted' ? deletedGroups : myGroups;
    return source.filter((group) => {
      if (groupViewMode === 'active' && Boolean(group.isArchived)) return false;
      if (groupViewMode === 'archived' && !Boolean(group.isArchived)) return false;
      if (!groupSearchQuery.trim()) return true;
      return group.name.toLowerCase().includes(groupSearchQuery.toLowerCase().trim());
    });
  }, [myGroups, deletedGroups, groupViewMode, groupSearchQuery]);

  const hasDetailSelected = Boolean(activeGroupId);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Standalone Workspace Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 h-15 flex items-center justify-between gap-3">
          {/* Left: Brand & Return Home */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => navigateTo('/')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              title="Back to FinSync Ji homepage"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Website</span>
            </button>

            <a
              href="/split"
              onClick={(e) => {
                e.preventDefault();
                setActiveGroupId(null);
                navigateTo('/split');
              }}
              className="flex items-center gap-2.5 min-w-0"
            >
              <img
                src="/assets/brand-logo.png"
                alt="FinSync Ji logo"
                className="w-8 h-8 rounded-xl object-cover shadow-xs shrink-0"
              />
              <div className="min-w-0 leading-tight">
                <span className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight block truncate">
                  FinSync Ji Split
                </span>
                <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 hidden sm:block truncate">
                  Standalone Group Expenses Workspace · <a className="underline" href="/help">Help</a>
                </span>
              </div>
            </a>
          </div>

          {/* Right: Preview Warning (if non-prod) + Account Controls + Theme Toggle */}
          <div className="flex items-center gap-2 shrink-0">
            {!firebaseEnv.verified && (
              <span
                title={firebaseEnv.reason ?? undefined}
                className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-[11px] font-bold shrink-0"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Local Preview Mode</span>
              </span>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-700" />}
            </button>

            {isSignedInWithGoogle && groupUser ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setIsAccountMenuOpen((prev) => !prev)}
                  className="flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  {groupUser.photoURL ? (
                    <img
                      src={groupUser.photoURL}
                      alt={groupUser.displayName}
                      className="w-7 h-7 rounded-lg object-cover shrink-0"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="w-7 h-7 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center justify-center shrink-0">
                      {(groupUser.displayName || 'U').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="hidden sm:block text-left leading-tight max-w-[140px]">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {groupUser.displayName}
                    </div>
                    {groupUser.email && (
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {groupUser.email}
                      </div>
                    )}
                  </div>
                </button>

                {isAccountMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setIsAccountMenuOpen(false)}
                    />
                    <div className="absolute right-0 mt-2 w-64 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl p-2 z-40 space-y-1">
                      <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800">
                        <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {groupUser.displayName}
                        </div>
                        {groupUser.email && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {groupUser.email}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={() => handleSignIn(true)}
                        className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Switch Google Account</span>
                      </button>

                      <button
                        type="button"
                        disabled={authBusy}
                        onClick={handleSignOut}
                        className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2 cursor-pointer"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Sign Out</span>
                      </button>
                      <button type="button" onClick={() => { setIsAccountMenuOpen(false); setResetInput(''); setResetConfirmOpen(true); }}
                        className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/30 flex items-center gap-2">
                        <Trash2 className="w-3.5 h-3.5" /> Reset to Zero (local data)
                      </button>
                      <a href="/delete-account?start=1" className="block rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                        Delete My Account
                      </a>
                      <div className="flex flex-wrap gap-x-3 px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                        <a href="/privacy" className="underline">Privacy Policy</a>
                        <a href="/terms" className="underline">Terms of Service</a>
                      </div>
                      {ACCOUNT_DELETION_REQUEST_URL && (
                        <a href={ACCOUNT_DELETION_REQUEST_URL} target="_blank" rel="noopener noreferrer"
                          className="block rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                          Open configured account deletion form
                        </a>
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1"><button type="button" onClick={() => { setResetInput(''); setResetConfirmOpen(true); }}
                className="p-2 rounded-xl border border-amber-200 text-amber-700 dark:border-amber-800 dark:text-amber-300"
                aria-label="Reset local Group Expenses to Zero" title="Reset local Group Expenses to Zero"><Trash2 className="w-4 h-4" /></button><button
                type="button"
                disabled={authBusy}
                onClick={() => handleSignIn(true)}
                aria-label="Sign in to FinSync Ji with Google"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer shrink-0"
              >
                {authBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
                <span>{authBusy ? 'Connecting…' : 'Sign in with Google'}</span>
              </button></div>
            )}
          </div>
        </div>
      </header>

      {/* Environment / Storage Warning Banner if applicable */}
      {isSignedInWithGoogle && registrationBlockReason && groupUser && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <p>{registrationBlockReason}</p>
          <button type="button" className="font-bold underline" onClick={() => setRegistrationUid(groupUser.uid)}>Complete profile</button>
        </div>
      )}
      {groupUser && groupUser.uid === registrationUid && (
        <RegistrationForm key={groupUser.uid} user={groupUser}
          onCancel={() => setRegistrationUid(null)}
          onComplete={() => { setRegistrationUid(null); showToast('Profile saved', 'success'); }}
        />
      )}

      {(!firebaseEnv.verified || migrationError) && (
        <div className="bg-amber-50/90 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/60 px-4 py-2 text-xs text-amber-800 dark:text-amber-300">
          <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {migrationError ||
                  firebaseEnv.reason ||
                  'Running in local offline mode: groups are stored locally in IndexedDB.'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Main Responsive Split Workspace */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-0 sm:px-6 py-0 sm:py-5 flex flex-col">
        <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-0 md:gap-5 min-h-[calc(100dvh-6.5rem)]">
          {/* Left Column: Groups List & Actions (hidden on mobile when a group is open) */}
          <aside
            className={`md:col-span-5 lg:col-span-4 flex flex-col bg-white dark:bg-slate-900 sm:rounded-3xl border-b sm:border border-slate-200/90 dark:border-slate-800 shadow-xs overflow-hidden ${
              hasDetailSelected ? 'hidden md:flex' : 'flex'
            }`}
          >
            <div className="p-4 space-y-4 overflow-y-auto flex-1">
              {/* Summary Strip */}
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-2xl bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200/70 dark:border-indigo-900/50">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">
                      Total Spent
                    </span>
                    <Coins className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  </div>
                  <div className="text-base font-extrabold text-indigo-700 dark:text-indigo-300 tabular-nums">
                    {formatPaiseINR(totalSpentAll)}
                  </div>
                </div>

                <div className="p-3.5 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/70 dark:border-emerald-900/50">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Groups
                    </span>
                    <Users className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div className="text-base font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums">
                    {myGroups.length}
                  </div>
                </div>
              </div>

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
                            disabled={busyInviteId !== null}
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
                            disabled={busyInviteId !== null}
                            onClick={async () => {
                              setBusyInviteId(invite.id);
                              try {
                                const gid = await acceptEmailInvite(invite.id);
                                showToast(`Joined ${invite.groupName || 'group'}`, 'success');
                                handleSelectGroup(gid);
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
                          disabled={busyInviteId !== null}
                          onClick={async () => {
                            setBusyInviteId(busyKey);
                            try {
                              const gid = await joinSuggestedGroup(suggestion);
                              showToast(`Opened ${suggestion.groupName}`, 'success');
                              handleSelectGroup(gid);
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

              {/* Primary Create / Join Actions */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsManualJoinOpen(true)}
                  className="py-2.5 px-3 bg-indigo-600 hover:bg-indigo-500 text-white rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Join Group</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsCreateGroupOpen(true)}
                  className="py-2.5 px-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Create Group</span>
                </button>
              </div>

              {/* Active / Archived / Deleted Filter */}
              {(activeGroupsCount > 0 || archivedGroupsCount > 0 || deletedGroups.length > 0) && (
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl text-[11px] font-semibold">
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
                    <Archive className="w-3 h-3" />
                    <span>Archived ({archivedGroupsCount})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupViewMode('deleted')}
                    className={`flex-1 py-1.5 px-2 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1 ${
                      groupViewMode === 'deleted'
                        ? 'bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 shadow-xs font-bold'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Deleted ({deletedGroups.length})</span>
                  </button>
                </div>
              )}

              {/* Search */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={groupSearchQuery}
                  onChange={(e) => setGroupSearchQuery(e.target.value)}
                  placeholder="Search expense groups..."
                  className="w-full pl-9 pr-8 py-2 bg-slate-100 dark:bg-slate-800/80 border border-transparent focus:border-emerald-500 rounded-xl text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 outline-none transition-colors"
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

              {/* Group List */}
              <div className="space-y-2">
                {!isMigrated || !isGroupAuthReady || isLoadingGroups ? (
                  <div className="py-12 text-center flex flex-col items-center justify-center gap-3">
                    <div className="w-7 h-7 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Loading groups...</p>
                  </div>
                ) : filteredGroups.length === 0 ? (
                  <div className="py-10 px-4 text-center space-y-2.5 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                    <Users className="w-7 h-7 text-slate-300 dark:text-slate-600 mx-auto" />
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                      {groupSearchQuery
                        ? 'No groups match your search'
                        : groupViewMode === 'deleted'
                        ? 'No deleted groups'
                        : groupViewMode === 'archived'
                        ? 'No archived groups'
                        : 'Create your first group or join using an invite link or code'}
                    </p>
                  </div>
                ) : (
                  filteredGroups.map((group: SharedGroup) => {
                    const isSelected = activeGroupId === group.id;
                    const isBusy = busyDeletedGroupId === group.id;
                    const isConfirmingPurge = confirmHardDeleteId === group.id;
                    const groupOutbox = syncStatus.byGroup[group.id];
                    const globeStatus: 'synced' | 'pending' | 'failed' =
                      groupOutbox && groupOutbox.failedCount > 0
                        ? 'failed'
                        : (groupOutbox && groupOutbox.pendingCount > 0) || group.syncStatus !== 'synced'
                        ? 'pending'
                        : 'synced';

                    return (
                      <div
                        key={group.id}
                        onClick={() => handleSelectGroup(group.id)}
                        className={`p-3.5 rounded-2xl border cursor-pointer transition-all space-y-2.5 ${
                          isSelected
                            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-500/70 dark:border-emerald-600/70'
                            : groupViewMode === 'deleted'
                            ? 'bg-white dark:bg-slate-900 border-rose-200/80 dark:border-rose-900/40 hover:bg-rose-50/30 dark:hover:bg-rose-950/15'
                            : 'bg-white dark:bg-slate-900 border-slate-200/90 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2.5">
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div
                              className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-white shrink-0 shadow-xs ${
                                groupViewMode === 'deleted' ? 'opacity-70' : ''
                              }`}
                              style={{ backgroundColor: group.avatarColor || '#059669' }}
                            >
                              <Users className="w-4 h-4 text-white" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                  {group.name}
                                </h3>
                                {groupViewMode !== 'deleted' && (
                                  <SyncGlobeBadge
                                    status={globeStatus}
                                    detailedState={syncStatus.byGroup[group.id]?.detailedState}
                                    onSync={() => retrySyncFailures(group.id)}
                                  />
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                                <span>{group.memberIds?.length || group.memberCount || group.memberUIDs?.length || 1} members</span>
                                <span>·</span>
                                <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                                  {formatPaiseINR(group.totalExpensesPaise)}
                                </span>
                              </div>
                            </div>
                          </div>

                          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                        </div>

                        {groupViewMode === 'deleted' && (
                          <div
                            className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100 dark:border-slate-800"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={async () => {
                                setBusyDeletedGroupId(group.id);
                                try {
                                  await restoreGroup(group.id);
                                  showToast(`"${group.name}" restored`, 'success');
                                } catch (err: any) {
                                  showToast(err?.message || 'Could not restore group', 'error');
                                } finally {
                                  setBusyDeletedGroupId(null);
                                }
                              }}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                              <span>Restore</span>
                            </button>

                            {group.syncStatus !== 'synced' && (
                              isConfirmingPurge ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={async () => {
                                      setBusyDeletedGroupId(group.id);
                                      try {
                                        await hardDeleteGroupPermanently(group.id);
                                        setConfirmHardDeleteId(null);
                                        showToast(`Removed unpublished group "${group.name}"`, 'info');
                                      } catch (err: any) {
                                        showToast(err?.message || 'Delete failed', 'error');
                                      } finally {
                                        setBusyDeletedGroupId(null);
                                      }
                                    }}
                                    className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmHardDeleteId(null)}
                                    className="px-2 py-1 text-[11px] text-slate-500 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmHardDeleteId(group.id)}
                                  className="px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200/70 dark:border-rose-900/50 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Delete Forever</span>
                                </button>
                              )
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </aside>

          {/* Right Column: Active Group Ledger Detail or Desktop Welcome Canvas */}
          <section
            className={`md:col-span-7 lg:col-span-8 flex flex-col bg-white dark:bg-slate-900 sm:rounded-3xl border-b sm:border border-slate-200/90 dark:border-slate-800 shadow-xs overflow-hidden ${
              hasDetailSelected ? 'flex' : 'hidden md:flex'
            }`}
          >
            {activeGroupId ? (
              <GroupDetailView
                groupId={activeGroupId}
                onBack={handleBackToList}
                showBackButton={true}
              />
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 sm:p-12 text-center space-y-6">
                <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <Sparkles className="w-8 h-8" />
                </div>

                <div className="max-w-md space-y-2">
                  <h2 className="text-xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                    Select a Group or Start a New Split Ledger
                  </h2>
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    Choose an expense group from the sidebar, join an existing group using an invite link or joining code, or create a new shared ledger compatible with FinSync Ji on Android.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setIsCreateGroupOpen(true)}
                    className="px-5 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-2 shadow-xs cursor-pointer transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Create Group</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsManualJoinOpen(true)}
                    className="px-5 py-2.5 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-2 shadow-xs cursor-pointer transition-colors"
                  >
                    <KeyRound className="w-4 h-4" />
                    <span>Join via Link or Code</span>
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </main>

      {isJoinModalOpen && (
        <JoinGroupView
          key={activeJoinToken ?? 'manual'}
          initialToken={activeJoinToken}
          onCancel={closeJoinModal}
          onSuccess={handleJoinedGroup}
        />
      )}

      <CreateGroupModal
        isOpen={isCreateGroupOpen}
        onClose={() => setIsCreateGroupOpen(false)}
        onGroupCreated={(newGroupId) => handleSelectGroup(newGroupId)}
      />

      <HtmlReportViewerModal />
      {resetConfirmOpen && <div className="fixed inset-0 z-[1000] grid place-items-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label="Confirm Reset to Zero">
        <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl dark:bg-slate-900 space-y-4">
          <h2 className="text-base font-bold">Reset local Group Expenses to Zero?</h2>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            This removes unpublished groups, their local members, expenses, settlements, and related local records in this browser.
            Shared cloud groups and other members are unchanged and may appear again through synchronization. Pending shared operations block the reset.
            Your sign-in, registration, and Google Drive backups remain.
          </p>
          <label className="block text-xs font-semibold">Type RESET to confirm
            <input value={resetInput} onChange={event => setResetInput(event.target.value)} disabled={resetBusy}
              className="mt-1 w-full rounded-xl border p-2 text-center font-mono uppercase dark:bg-slate-800 dark:border-slate-700" autoFocus />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" disabled={resetBusy} onClick={() => setResetConfirmOpen(false)} className="rounded-xl border px-4 py-2 text-xs">Cancel</button>
            <button type="button" disabled={resetBusy || resetInput.trim().toUpperCase() !== 'RESET'} onClick={() => void handleResetToZero()}
              className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-40">{resetBusy ? 'Resetting…' : 'Reset to Zero'}</button>
          </div>
        </div>
      </div>}
    </div>
  );
};

export const SplitAppRoot: React.FC<SplitAppRootProps> = ({ routeMatch }) => {
  useEffect(() => {
    const serviceWorker = navigator.serviceWorker;
    if (!import.meta.env.PROD || !serviceWorker) return;
    // A direct visit can load these chunks before the service worker controls the page.
    void serviceWorker.ready.then(registration => {
      const urlsToCache = new Set<string>();
      for (const entry of performance.getEntriesByType('resource')) {
        const url = new URL(entry.name);
        if (url.origin === location.origin && /^\/assets\/[^/]+\.(js|css)$/.test(url.pathname)) {
          urlsToCache.add(url.href);
        }
      }
      registration.active?.postMessage({ type: 'CACHE_URLS', payload: { urlsToCache: [...urlsToCache] } });
    }).catch(() => {});
  }, []);

  return (
    <GroupExpenseProvider>
      <SplitWorkspaceContent routeMatch={routeMatch} />
    </GroupExpenseProvider>
  );
};

export default SplitAppRoot;
