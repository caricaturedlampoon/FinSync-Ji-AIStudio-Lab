import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Info,
  Mail,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useAppActions, useAppData } from '../../context/AppContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { KeyboardAwareDialog } from '../common/KeyboardAwareDialog';
import { formatPaiseINR } from '../../types/groupExpense';
import {
  ACCOUNT_DELETION_LIVE_ACTIVATION_ENABLED,
  ACCOUNT_DELETION_REQUEST_URL,
  AccountDeletionError,
  buildExternalAccountDeletionRequest,
  evaluateAccountDeletionEligibility,
  executeResumableAccountDeletion,
  loadAccountDeletionJournal,
  type AccountDeletionEligibility,
  type AccountDeletionJournal,
} from '../../services/firebase/accountLifecycle';

interface DeleteAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const DeleteAccountModal: React.FC<DeleteAccountModalProps> = ({ isOpen, onClose }) => {
  const { debts, transactions, googleUser, userProfile } = useAppData();
  const groups = useGroupExpenseContext();
  const {
    clearLocalAccountAfterDeletion,
    showToast,
    setIsSettingsModalOpen,
  } = useAppActions();

  const [isLoading, setIsLoading] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmation, setConfirmation] = useState<{ uid: string | null; text: string } | null>(null);
  const [eligibility, setEligibility] = useState<AccountDeletionEligibility | null>(null);
  const [journal, setJournal] = useState<AccountDeletionJournal | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const deletionRunning = useRef(false);
  const eligibilityRequest = useRef(0);
  const closeUnlessDeleting = useCallback(() => {
    if (!deletionRunning.current) onClose();
  }, [onClose]);
  useRegisterOverlay(isOpen, 'delete_my_account_modal', 'Delete My Account', closeUnlessDeleting);

  const uid = googleUser?.uid ?? null;
  const confirmText = confirmation?.uid === uid ? confirmation.text : '';
  const accountKey = uid && uid !== 'user_me' ? `account:${uid}` : 'local:user_me';

  const refreshEligibility = useCallback(async () => {
    if (deletionRunning.current) return;
    const request = ++eligibilityRequest.current;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const repo = getGlobalGroupRepository();
      const result = await evaluateAccountDeletionEligibility({
        repo,
        uid,
        accountKey,
        debts,
        transactions,
      });
      if (request === eligibilityRequest.current) {
        setEligibility(result);
        setJournal(loadAccountDeletionJournal(uid));
      }
    } catch (err: unknown) {
      if (request === eligibilityRequest.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to evaluate account deletion eligibility.');
      }
    } finally {
      if (request === eligibilityRequest.current) setIsLoading(false);
    }
  }, [uid, accountKey, debts, transactions]);

  useEffect(() => {
    if (isOpen) void refreshEligibility();
    return () => { eligibilityRequest.current++; };
  }, [isOpen, refreshEligibility]);
  useEffect(() => { setConfirmation(null); }, [isOpen, uid]);

  if (!isOpen) return null;

  const isResumingPartialCleanup = Boolean(journal?.uid === uid && (journal.stage !== 'eligible' || journal.groupIds?.length));
  const isLiveDeletionAllowed = ACCOUNT_DELETION_LIVE_ACTIVATION_ENABLED;
  const canExecuteDeletion =
    isLiveDeletionAllowed &&
    Boolean(uid && uid !== 'user_me') &&
    !isLoading &&
    confirmText.trim().toUpperCase() === 'DELETE';

  const externalRequest = buildExternalAccountDeletionRequest({
    uid: googleUser?.uid,
    email: googleUser?.email || userProfile?.email,
    displayName: googleUser?.displayName || userProfile?.name,
  });

  const handleCopyExternalRequest = async () => {
    const header = externalRequest.supportEmail ? `To: ${externalRequest.supportEmail}\n` : '';
    const fullText = `${header}Subject: ${externalRequest.subject}\n\n${externalRequest.body}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullText);
        showToast(
          externalRequest.supportEmail
            ? 'Request text copied to clipboard (manual email required; account is not deleted automatically).'
            : 'Request summary copied to clipboard.',
          'info',
        );
      } else if (externalRequest.supportEmail) {
        showToast(`Send request to ${externalRequest.supportEmail}`, 'info');
      } else {
        showToast('Support email is not configured in this build.', 'info');
      }
    } catch {
      showToast(
        externalRequest.supportEmail
          ? `Send request to ${externalRequest.supportEmail}`
          : 'Support email is not configured in this build.',
        'info',
      );
    }
  };

  const handleDeleteAccount = async () => {
    if (!uid || uid === 'user_me' || !canExecuteDeletion || deletionRunning.current) return;
    deletionRunning.current = true;
    setIsDeleting(true);
    setErrorMsg(null);
    try {
      const repo = getGlobalGroupRepository();
      await executeResumableAccountDeletion({
        repo,
        uid,
        accountKey,
        confirmation: confirmText,
        clearLocalState: clearLocalAccountAfterDeletion,
        completeSharedGroup: async groupId => {
          if (groups.groupUser?.uid !== uid) throw new Error('Your group sync session changed. Try again with the same Google account.');
          await groups.deleteGroupWithMode({ groupId, mode: 'keep_ledger' });
        },
      });
      showToast('Your FinSync account and account-specific cloud records were deleted. Your local ledger and backup files are still available.', 'success');
      setIsSettingsModalOpen(false);
      onClose();
    } catch (err: unknown) {
      setJournal(loadAccountDeletionJournal(uid));
      if (err instanceof AccountDeletionError && err.code === 'not-eligible') {
        await refreshEligibilityAfterFailure();
      }
      setErrorMsg(err instanceof Error ? err.message : 'Account deletion did not complete.');
    } finally {
      deletionRunning.current = false;
      setIsDeleting(false);
    }
  };

  const refreshEligibilityAfterFailure = async () => {
    try {
      setEligibility(await evaluateAccountDeletionEligibility({
        repo: getGlobalGroupRepository(), uid, accountKey, debts, transactions,
      }));
    } catch {
      // Keep the original failure visible and let the user re-check.
    }
  };

  return (
    <KeyboardAwareDialog
      labelledBy="delete-account-title"
      backdropClassName="z-[75] bg-black/70 backdrop-blur-sm animate-in fade-in duration-150"
      panelClassName="max-w-lg max-h-[min(100%,90dvh)] rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl"
    >
        <header className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <Trash2 className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2 id="delete-account-title" className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                Delete My Account
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {googleUser?.email || 'Sign in required for cloud account removal'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeUnlessDeleting}
            disabled={isDeleting}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </header>

        <div className="keyboard-aware-scroll overflow-y-auto overscroll-contain p-5 space-y-4 text-xs">
          <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 space-y-1.5 text-amber-950 dark:text-amber-200">
            <div className="flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <p className="font-bold">What account deletion does</p>
            </div>
            <p className="text-[11px] leading-relaxed opacity-90">
              In a shared group with other active members, your balance must be exactly ₹0.00. As the last active member, you can close the group and discard outstanding obligations, including allocations to Not Joined slots. FinSync completes final sync and checks for unresolved changes before leaving or closing groups.
            </p>
            <p className="text-[11px] leading-relaxed opacity-90">
              Your FinSync cloud account and account-specific records are removed. Other members keep their shared history. Your personal ledger, local-only groups, Individual Debts, and existing local and Google Drive backup files stay available. Google Drive access is disconnected.
            </p>
          </div>

          {/* Eligibility / Obligation Summary */}
          {isLoading ? (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-slate-500">
              <RefreshCw className="w-5 h-5 animate-spin text-emerald-500" />
              <span>Checking group settlements, sync queue, and conflicts...</span>
            </div>
          ) : eligibility ? (
            <div className="space-y-3">
              {/* Blocking checks */}
              {eligibility.blockingReasons.length > 0 ? (
                <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 space-y-2 text-rose-900 dark:text-rose-200">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                      <span>Action Required Before Deletion</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void refreshEligibility()}
                      className="text-[11px] font-bold underline cursor-pointer"
                    >
                      Re-check
                    </button>
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-[11px] leading-relaxed">
                    {eligibility.blockingReasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 flex items-start gap-2.5 text-emerald-900 dark:text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold">
                      {isResumingPartialCleanup ? 'Account deletion can be resumed' : 'Local eligibility check passed'}
                    </p>
                    <p className="text-[11px] opacity-90">
                      FinSync checks your current cloud memberships and eligibility after Google reauthentication.
                    </p>
                  </div>
                </div>
              )}

              {/* Outstanding group obligations breakdown */}
              {eligibility.unsettledGroups.length > 0 && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
                  {eligibility.unsettledGroups.map(group => (
                    <div key={group.groupId} className="p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 dark:text-white truncate">
                          {group.groupName}
                        </span>
                        <span className={`font-extrabold tabular-nums ${
                          group.selfNetPaise > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}>
                          {group.selfNetPaise > 0 ? 'Owed to you: ' : 'You owe: '}
                          {formatPaiseINR(Math.abs(group.selfNetPaise))}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 flex items-start gap-2">
                <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                <span>{eligibility.individualDebtsSummaryText}</span>
              </div>
            </div>
          ) : null}

          {errorMsg && (
            <p role="alert" className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-rose-900 dark:text-rose-200 text-[11px] font-semibold leading-relaxed">
              {errorMsg}
            </p>
          )}

          {!isLiveDeletionAllowed && (
            <p className="p-3.5 rounded-2xl bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200">
              In-app account deletion is disabled in this build.
            </p>
          )}

          {isLiveDeletionAllowed && uid && uid !== 'user_me' && (
            <div className="p-4 rounded-2xl bg-rose-50/50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/50 space-y-2.5">
              <label htmlFor="delete-account-confirm" className="block font-bold text-rose-900 dark:text-rose-200">
                Type <span className="font-mono">DELETE</span> to confirm permanent account deletion. You’ll be asked to verify the same Google account.
              </label>
              <input
                id="delete-account-confirm"
                type="text"
                value={confirmText}
                onChange={e => setConfirmation({ uid, text: e.target.value })}
                placeholder="Type DELETE"
                disabled={isDeleting}
                autoComplete="off"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 text-slate-900 dark:text-white font-mono text-xs outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
          )}

          {(ACCOUNT_DELETION_REQUEST_URL || externalRequest.mailtoUrl) && (
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 space-y-2">
              <p className="font-bold text-slate-900 dark:text-white">Account deletion support</p>
              <div className="flex flex-wrap gap-2">
                {ACCOUNT_DELETION_REQUEST_URL && (
                  <a href={ACCOUNT_DELETION_REQUEST_URL} target="_blank" rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 text-white text-[11px] font-bold">
                    Open account deletion page
                  </a>
                )}
                {externalRequest.mailtoUrl && (
                  <a href={externalRequest.mailtoUrl}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-[11px] font-bold">
                    <Mail className="w-3.5 h-3.5" />
                    Email Deletion Request
                  </a>
                )}
                <button type="button" onClick={() => void handleCopyExternalRequest()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-[11px] font-bold">
                  <Copy className="w-3.5 h-3.5" />
                  Copy Request Details
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/90 flex flex-wrap items-center justify-end gap-2.5 shrink-0">
          <button type="button" onClick={closeUnlessDeleting} disabled={isDeleting}
            className="px-4 py-2 rounded-xl bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold cursor-pointer">
            Cancel
          </button>
          <button type="button" disabled={!canExecuteDeletion || isDeleting} onClick={() => void handleDeleteAccount()}
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-sm">
            <Trash2 className="w-3.5 h-3.5" />
            {isDeleting ? 'Deleting Account…' : isResumingPartialCleanup ? 'Resume Account Deletion' : 'Delete My Account'}
          </button>
        </div>
    </KeyboardAwareDialog>
  );
};
