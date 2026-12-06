import React, { useEffect, useId, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GroupDeletionEligibilityResult,
  GroupDeletionMode,
} from '../../groupExpenseRepository/domain';
import { formatPaiseINR, type SharedGroup } from '../../types/groupExpense';
import type { ModeBDeletionImpactPreview } from '../../utils/groupPassbookSync';
import { formatINR } from '../../utils/formatters';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { useAppActions } from '../../context/AppContext';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { CLOUD_GROUP_DELETION_ENABLED } from '../../services/firebase/cloudGroupDeletion';
import { KeyboardAwareDialog } from '../common/KeyboardAwareDialog';

interface DeleteGroupModalProps {
  group: SharedGroup | null;
  isOpen: boolean;
  onClose: () => void;
  onDeleted: (groupId: string, mode: GroupDeletionMode) => void;
  platform?: 'android' | 'web';
}

export const DeleteGroupModal: React.FC<DeleteGroupModalProps> = ({
  group,
  isOpen,
  onClose,
  onDeleted,
  platform = 'web',
}) => {
  const titleId = useId();
  const {
    evaluateDeletionEligibility,
    computeModeBImpactPreview,
    deleteGroupWithMode,
    dismissGroupSyncErrors,
  } = useGroupExpenseContext();
  const { showToast } = useAppActions();

  const [isLoading, setIsLoading] = useState(false);
  const [eligibility, setEligibility] = useState<GroupDeletionEligibilityResult | null>(null);
  const [preview, setPreview] = useState<ModeBDeletionImpactPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [selectedMode, setSelectedMode] = useState<GroupDeletionMode>('keep_ledger');
  const [modeBConfirmStep, setModeBConfirmStep] = useState(false);
  const [modeBChecked, setModeBChecked] = useState(false);
  const [modeBTypeText, setModeBTypeText] = useState('');
  const [discardConfirmStep, setDiscardConfirmStep] = useState(false);
  const [discardChecked, setDiscardChecked] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useRegisterOverlay(isOpen, 'group_delete_modal', 'Delete Group', () => {
    if (!isSubmitting) onClose();
  });

  useEffect(() => {
    if (!isOpen || !group) return;
    let cancelled = false;
    setSelectedMode('keep_ledger');
    setModeBConfirmStep(false);
    setModeBChecked(false);
    setModeBTypeText('');
    setDiscardConfirmStep(false);
    setDiscardChecked(false);
    setSubmitError(null);
    setPreviewError(null);
    setEligibility(null);
    setPreview(null);
    setIsLoading(true);

    (async () => {
      try {
        const result = await evaluateDeletionEligibility(group.id);
        if (cancelled) return;
        setEligibility(result);
        if (result.eligible) {
          try {
            const impact = await computeModeBImpactPreview(group.id);
            if (!cancelled) setPreview(impact);
          } catch (err: any) {
            if (!cancelled) setPreviewError(err?.message || 'Unable to compute personal ledger impact preview.');
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          setSubmitError(err?.message || 'Unable to evaluate group deletion eligibility.');
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, group?.id, evaluateDeletionEligibility, computeModeBImpactPreview]);

  if (!isOpen || !group) return null;

  const isSharedGroup =
    eligibility?.publicationState
      ? eligibility.publicationState !== 'local_only'
      : Boolean(group.publicationState && group.publicationState !== 'local_only');
  const isNonLastSharedLeaveDisabled = Boolean(
    isSharedGroup && eligibility?.actionType === 'leave' && !CLOUD_GROUP_DELETION_ENABLED,
  );
  const isSharedTerminalCloseDisabled = Boolean(
    isSharedGroup && eligibility?.actionType === 'terminal_close' && !CLOUD_GROUP_DELETION_ENABLED,
  );
  const isDepartedLocalRemoval = eligibility?.actionType === 'local_remove' && eligibility.localRemovalReason === 'departed_member';
  const isMissingCloudLocalRemoval = eligibility?.actionType === 'local_remove' && eligibility.localRemovalReason === 'missing_cloud';
  const localRemovalLabel = platform === 'web'
    ? 'Remove from This Device'
    : isMissingCloudLocalRemoval
      ? 'Remove Local Copy'
      : isDepartedLocalRemoval
        ? 'Remove Group Locally'
        : 'Delete Locally Only';
  const unresolvedOperations = eligibility?.unresolvedOperations ?? [];
  const requiresDiscardConsent = eligibility?.actionType === 'local_remove' && unresolvedOperations.length > 0;
  const discardStepActive = discardConfirmStep || (modeBConfirmStep && requiresDiscardConsent);

  const handleConfirmDelete = async () => {
    if (!eligibility?.eligible) return;
    if (isNonLastSharedLeaveDisabled) {
      setSubmitError(
        'Shared cloud departure is disabled in this release.',
      );
      return;
    }

    if (selectedMode === 'remove_ledger' && (previewError || !preview)) {
      setSubmitError(previewError || 'Personal ledger impact preview is required before permanent deletion.');
      return;
    }

    if (selectedMode === 'remove_ledger' && !modeBConfirmStep) {
      setModeBConfirmStep(true);
      if (requiresDiscardConsent) setDiscardConfirmStep(true);
      return;
    }

    if (requiresDiscardConsent && !discardConfirmStep) {
      setDiscardConfirmStep(true);
      return;
    }
    if (requiresDiscardConsent && !discardChecked) {
      setSubmitError('Confirm that you understand the unresolved local changes will be discarded.');
      return;
    }

    if (selectedMode === 'remove_ledger') {
      if (!modeBChecked || modeBTypeText.trim().toUpperCase() !== 'DELETE') {
        setSubmitError('Confirm the checkbox and type DELETE to permanently remove ledger entries.');
        return;
      }
    }

    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await deleteGroupWithMode({
        groupId: group.id,
        mode: selectedMode,
        expectedFingerprint: selectedMode === 'remove_ledger' ? preview?.fingerprint : undefined,
        unresolvedOperationDiscardConsent: requiresDiscardConsent ? discardChecked : undefined,
        unresolvedOperationDiscardReason: requiresDiscardConsent
          ? 'User confirmed discard of ' + unresolvedOperations.length + ' unresolved local operation(s) during ' + selectedMode + ' removal.'
          : undefined,
      });
      showToast(
        isSharedTerminalCloseDisabled
          ? `"${group.name}" was deleted locally. Cloud closure remains disabled under Spark rules.`
          : selectedMode === 'keep_ledger'
          ? eligibility?.actionType === 'local_remove'
            ? `"${group.name}" removed from this device. Your passbook and debt history remain intact.`
            : `"${group.name}" closed. Your passbook and debt history remain intact.`
          : `"${group.name}" and its linked personal ledger entries were permanently deleted.`,
        'info',
      );
      onDeleted(group.id, selectedMode);
      onClose();
    } catch (err: any) {
      const msg = err?.message || 'Failed to delete group.';
      setSubmitError(msg);
      if (selectedMode === 'remove_ledger' && msg.toLowerCase().includes('preview')) {
        // Refresh preview automatically if fingerprint went stale
        try {
          const fresh = await computeModeBImpactPreview(group.id);
          setPreview(fresh);
          setModeBConfirmStep(false);
          setModeBChecked(false);
          setModeBTypeText('');
          setDiscardConfirmStep(false);
          setDiscardChecked(false);
        } catch {
          /* ignore */
        }
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <KeyboardAwareDialog
      labelledBy={titleId}
      backdropClassName="z-70 bg-black/60 backdrop-blur-xs"
      panelClassName="max-w-lg max-h-[min(100%,90vh)] bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl"
      onBackdropClick={() => {
        if (!isSubmitting) onClose();
      }}
    >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <Trash2 className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 id={titleId} className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                Close or Delete &ldquo;{group.name}&rdquo;
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Choose how to handle this group on this device
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="keyboard-aware-scroll overflow-y-auto overscroll-contain p-5 space-y-4">
          {isLoading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2.5 text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
              <p className="text-xs font-medium">Checking group balances & sync status...</p>
            </div>
          ) : eligibility && !eligibility.eligible ? (
            /* Ineligible Blocking View */
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h4 className="text-xs sm:text-sm font-bold text-amber-900 dark:text-amber-200">
                      {eligibility.actionType === 'leave'
                        ? 'You cannot leave or delete this group yet'
                        : 'This group cannot be closed or deleted yet'}
                    </h4>
                    <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                      {eligibility.actionType === 'leave'
                        ? 'When other active members remain, your own balance must be exactly ₹0.00 with no pending cloud syncs or conflicts.'
                        : 'Resolve pending cloud syncs and unresolved conflicts before deleting or permanently closing this group.'}
                    </p>
                  </div>
                </div>

                <ul className="space-y-1.5 pl-7 list-disc text-xs text-amber-900 dark:text-amber-200">
                  {eligibility.reasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
                {eligibility.rejectedCloudOutboxCount > 0 && (group.isTerminal || (group.deletionStatus && group.deletionStatus !== 'active')) && (
                  <div className="pt-2 pl-7">
                    <button
                      type="button"
                      onClick={async () => {
                        await dismissGroupSyncErrors(group.id);
                        const refreshed = await evaluateDeletionEligibility(group.id);
                        setEligibility(refreshed);
                        if (refreshed.eligible) {
                          const impact = await computeModeBImpactPreview(group.id).catch(() => null);
                          if (impact) setPreview(impact);
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer"
                    >
                      Clear Blocked Offline Sync &amp; Re-check
                    </button>
                  </div>
                )}
              </div>

              {eligibility.nonZeroMembers.length > 0 && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                  <div className="px-3.5 py-2 bg-slate-50 dark:bg-slate-800/50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Outstanding Member Balances
                  </div>
                  {eligibility.nonZeroMembers.map((m) => (
                    <div key={m.memberId} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-bold text-slate-900 dark:text-white">{m.displayName}</span>
                        {m.status !== 'active' && (
                          <span className="ml-2 text-[10px] font-semibold uppercase text-amber-600 dark:text-amber-400">
                            ({m.status})
                          </span>
                        )}
                      </div>
                      <span
                        className={`font-black tabular-nums ${
                          m.netBalancePaise > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {m.netBalancePaise > 0
                          ? `Owed ${formatPaiseINR(m.netBalancePaise)}`
                          : `Owes ${formatPaiseINR(Math.abs(m.netBalancePaise))}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : eligibility?.eligible ? (
            /* Eligible Deletion Mode Selector */
            <div className="space-y-4">
              {isSharedGroup && (
                <div
                  className={`p-3 rounded-2xl border flex items-start gap-2.5 ${
                    isNonLastSharedLeaveDisabled
                      ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60'
                      : 'bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900/50'
                  }`}
                >
                  <Info
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      isNonLastSharedLeaveDisabled
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-sky-600 dark:text-sky-400'
                    }`}
                  />
                  <p
                    className={`text-[11px] leading-relaxed ${
                      isNonLastSharedLeaveDisabled
                        ? 'text-amber-900 dark:text-amber-200'
                        : 'text-sky-900 dark:text-sky-200'
                    }`}
                  >
                    {group.isTerminal || eligibility.actionType === 'local_remove'
                      ? 'You are no longer an active member of this group. Removing it affects only this device and leaves your chosen personal ledger state intact.'
                      : isNonLastSharedLeaveDisabled
                      ? 'Shared cloud departure is disabled in this release.'
                      : isSharedTerminalCloseDisabled
                      ? (eligibility.discardedBalancesCount ?? 0) > 0
                        ? `You are the last active member. Closing on this device discards ${eligibility.discardedBalancesCount} remaining local balance(s).`
                        : 'You are the last active member. This action removes the group from this device.'
                      : eligibility.actionType === 'terminal_close'
                      ? (eligibility.discardedBalancesCount ?? 0) > 0
                        ? 'You are the last active member. Closing permanently ends the group, discards outstanding group balances, and invalidates invitations. Your personal ledger follows the option you choose below.'
                        : 'You are the last active member. Closing permanently terminates the group, invalidates all invitations, and makes cloud cleanup eligible.'
                      : 'Leaving will sync your permanent departure to the cloud before performing the selected local deletion mode. Remaining active members keep full historical records.'}
                  </p>
                </div>
              )}

              {requiresDiscardConsent && (
                <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 space-y-2.5">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-[11px] font-bold text-amber-900 dark:text-amber-200">Unresolved local changes</p>
                      <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed mt-0.5">
                        These changes were not committed to the cloud. Discarding them will not reverse previously committed cloud transactions. You can cancel without changing any records.
                      </p>
                    </div>
                  </div>
                  <ul className="space-y-1 pl-6 list-disc text-[11px] text-amber-900 dark:text-amber-200">
                    {unresolvedOperations.map((operation) => (
                      <li key={operation.id}>
                        <span className="font-semibold">{operation.operationKind}</span>
                        {operation.description ? ' — ' + operation.description : ''}
                        {operation.amountPaise !== undefined ? ' — ' + formatPaiseINR(operation.amountPaise) : ''}
                      </li>
                    ))}
                  </ul>
                  {discardStepActive && (
                    <label className="flex items-start gap-2 cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        checked={discardChecked}
                        onChange={(e) => setDiscardChecked(e.target.checked)}
                        className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                      />
                      <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200 leading-snug">
                        I understand these unresolved local changes will be discarded and will not be retried or republished.
                      </span>
                    </label>
                  )}
                </div>
              )}

              {!modeBConfirmStep ? (
                <div className="space-y-2.5">
                  {/* Keep Ledger */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMode('keep_ledger');
                      setSubmitError(null);
                    }}
                    className={`w-full text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                      selectedMode === 'keep_ledger'
                        ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20 ring-1 ring-emerald-500/40'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                          <span>Keep Ledger Entries</span>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                            Recommended
                          </span>
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                          Remove this group from your list while keeping all related transactions in your passbooks and debt ledgers. Your financial history and account balances remain unchanged.
                        </p>
                      </div>
                      <CheckCircle2
                        className={`w-4.5 h-4.5 shrink-0 mt-0.5 ${
                          selectedMode === 'keep_ledger' ? 'text-emerald-600' : 'text-slate-300 dark:text-slate-700'
                        }`}
                      />
                    </div>
                  </button>

                  {/* Option 2: Complete Deletion */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMode('remove_ledger');
                      setSubmitError(null);
                    }}
                    className={`w-full text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                      selectedMode === 'remove_ledger'
                        ? 'border-rose-500 bg-rose-50/50 dark:bg-rose-950/20 ring-1 ring-rose-500/40'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs sm:text-sm font-bold text-rose-700 dark:text-rose-300">
                          Complete Deletion
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                          Remove the group and its group-linked entries from your passbooks and debt ledgers. Affected balances will be recalculated. This action cannot be undone.
                        </p>
                      </div>
                      <CheckCircle2
                        className={`w-4.5 h-4.5 shrink-0 mt-0.5 ${
                          selectedMode === 'remove_ledger' ? 'text-rose-600' : 'text-slate-300 dark:text-slate-700'
                        }`}
                      />
                    </div>
                  </button>
                </div>
              ) : null}

              {/* Complete Deletion Financial Impact Preview */}
              {selectedMode === 'remove_ledger' && (
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-rose-200 dark:border-rose-900/50 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-rose-700 dark:text-rose-300 uppercase tracking-wider">
                      Personal Ledger Impact Preview
                    </span>
                  </div>

                  {previewError ? (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 text-xs text-rose-700 dark:text-rose-300">
                      {previewError}
                    </div>
                  ) : preview ? (
                    <div className="space-y-2.5 text-xs">
                      <div className="grid grid-cols-2 gap-2">
                        <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">Transactions Removed</span>
                          <span className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                            {preview.affectedTransactionCount}
                          </span>
                          <span className="text-[10px] text-slate-500 block">
                            {preview.affectedPersonalExpenseCount} share · {preview.affectedHistoricalPaymentCount} payment · {preview.affectedDebtTransferCount} debt
                          </span>
                        </div>
                        <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">Debt Contacts</span>
                          <span className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                            {preview.removedDebtContactsCount} removed
                          </span>
                          <span className="text-[10px] text-slate-500 block">
                            {preview.recalculatedDebtContactsCount} personal contacts recalculated
                          </span>
                        </div>
                      </div>

                      {preview.accountImpacts.length > 0 ? (
                        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                          <div className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Account Balance Changes
                          </div>
                          {preview.accountImpacts.map((imp) => (
                            <div key={imp.accountId} className="px-3 py-2 flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                                {imp.accountName}
                              </span>
                              <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
                                {formatINR(imp.beforeBalance)} →{' '}
                                <strong className="text-slate-900 dark:text-white">{formatINR(imp.afterBalance)}</strong>{' '}
                                ({imp.delta >= 0 ? `+${formatINR(imp.delta)}` : formatINR(imp.delta)})
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-500">No personal account balances will change.</p>
                      )}

                      {preview.hasCreditCardPaymentsWarning && (
                        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <p className="text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                            Independent credit card bill payments remain intact and may create a surplus balance if group expenses charged to that card are removed.
                          </p>
                        </div>
                      )}
                    </div>
                  ) : null}

                  {modeBConfirmStep && (
                    <div className="pt-2 border-t border-rose-200 dark:border-rose-900/50 space-y-3">
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={modeBChecked}
                          onChange={(e) => setModeBChecked(e.target.checked)}
                          className="mt-0.5 rounded border-rose-400 text-rose-600 focus:ring-rose-500"
                        />
                        <span className="text-[11px] font-semibold text-rose-900 dark:text-rose-200 leading-snug">
                          I understand this permanently deletes &ldquo;{group.name}&rdquo; from this device and removes the personal ledger transactions listed above.
                        </span>
                      </label>

                      <div>
                        <label htmlFor={`${titleId}-confirmation`} className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                          Type <span className="font-mono text-rose-600 dark:text-rose-400">DELETE</span> to confirm
                        </label>
                        <input
                          id={`${titleId}-confirmation`}
                          type="text"
                          value={modeBTypeText}
                          onChange={(e) => setModeBTypeText(e.target.value)}
                          placeholder="DELETE"
                          autoComplete="off"
                          className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 text-xs font-mono font-bold text-slate-900 dark:text-white outline-none focus:border-rose-500"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}

          {submitError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs font-semibold text-rose-700 dark:text-rose-300">
              {submitError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 flex flex-wrap items-center justify-end gap-2.5 shrink-0">
          {modeBConfirmStep || (discardConfirmStep && selectedMode === 'keep_ledger') ? (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setModeBConfirmStep(false);
                setDiscardConfirmStep(false);
                setDiscardChecked(false);
                setSubmitError(null);
              }}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
          )}

          {eligibility?.eligible && (
            <button
              type="button"
              disabled={
                isSubmitting ||
                isNonLastSharedLeaveDisabled ||
                (selectedMode === 'remove_ledger' && (Boolean(previewError) || !preview)) ||
                (selectedMode === 'remove_ledger' &&
                  modeBConfirmStep &&
                  (!modeBChecked || modeBTypeText.trim().toUpperCase() !== 'DELETE')) ||
                (requiresDiscardConsent && discardStepActive && !discardChecked)
              }
              onClick={handleConfirmDelete}
              className={`px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 shadow-sm transition-all cursor-pointer disabled:opacity-50 ${
                selectedMode === 'remove_ledger'
                  ? 'bg-rose-600 hover:bg-rose-500'
                  : 'bg-emerald-600 hover:bg-emerald-500'
              }`}
            >
              {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              <span>
                {selectedMode === 'keep_ledger'
                  ? eligibility?.actionType === 'local_remove'
                    ? localRemovalLabel
                    : isSharedTerminalCloseDisabled
                    ? 'Delete Locally Only'
                    : eligibility?.actionType === 'terminal_close'
                    ? 'Permanently Close Group'
                    : 'Leave & Keep Ledger'
                  : modeBConfirmStep
                  ? isSharedTerminalCloseDisabled
                    ? 'Delete Locally & Clear Ledger'
                    : requiresDiscardConsent
                      ? 'Confirm Discard & Complete Deletion'
                      : 'Complete Deletion'
                  : discardConfirmStep
                    ? 'Confirm Discard & Remove'
                    : 'Review Final Confirmation'}
              </span>
            </button>
          )}
        </div>
    </KeyboardAwareDialog>
  );
};
