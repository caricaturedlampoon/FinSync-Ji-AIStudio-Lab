import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Link2,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useAppActions, useAppData } from '../../context/AppContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { KeyboardAwareDialog } from '../common/KeyboardAwareDialog';
import {
  formatPaiseINR,
  paiseToRupees,
  rupeesToPaise,
  type GroupMember,
  type SettlementRecord,
} from '../../types/groupExpense';
import { formatDate, getDebtContactSummary, SYSTEM_DEBT_ACCOUNT_ID, toInputDate } from '../../utils/formatters';
import { resolveGroupDebtContact } from '../../utils/groupDebtContact';
import { SettlementAccountField } from './SettlementAccountField';

export interface CanonicalGroupSettlementModalProps {
  isOpen: boolean;
  onClose: () => void;
  groupId: string;
  groupName: string;
  members: GroupMember[];
  selfMemberId: string;
  payerMemberId: string;
  receiverMemberId: string;
  initialAmountRupees?: string;
  onSettled?: () => void;
  onSwitchToLinkExisting?: (existingSettlement: SettlementRecord) => void;
}

export const CanonicalGroupSettlementModal: React.FC<CanonicalGroupSettlementModalProps> = ({
  isOpen,
  onClose,
  groupId,
  groupName,
  members,
  selfMemberId,
  payerMemberId,
  receiverMemberId,
  initialAmountRupees,
  onSettled,
  onSwitchToLinkExisting,
}) => {
  const titleId = useId();
  const { accounts, debts, transactions } = useAppData();
  const { showToast } = useAppActions();
  const { reviewSettlement, createSettlement, verifySettlementPosting } = useGroupExpenseContext();

  const [amount, setAmount] = useState(initialAmountRupees || '');
  const [date, setDate] = useState(toInputDate(new Date()));
  const [accountId, setAccountId] = useState('');
  const [note, setNote] = useState('Settle group balance');
  const [settlementId, setSettlementId] = useState(() => `set_${crypto.randomUUID()}`);
  const [confirmDistinctPayment, setConfirmDistinctPayment] = useState(false);
  const [confirmedAdjustment, setConfirmedAdjustment] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [recordForOthers, setRecordForOthers] = useState(false);
  const [selectedPayer, setSelectedPayer] = useState(payerMemberId);
  const [selectedReceiver, setSelectedReceiver] = useState(receiverMemberId);
  const eligibleMembers = useMemo(() => members.filter(member => member.status === 'active' || member.status === 'pending'), [members]);
  const effectivePayerId = recordForOthers ? selectedPayer : payerMemberId;
  const effectiveReceiverId = recordForOthers ? selectedReceiver : receiverMemberId;

  const [reviewState, setReviewState] = useState<{
    loading: boolean;
    valid: boolean;
    error?: string;
    maxAllowedPaise: number;
    suggestedPaise: number;
    possibleDuplicate: boolean;
    duplicateCandidates: SettlementRecord[];
  }>({
    loading: false,
    valid: true,
    maxAllowedPaise: 0,
    suggestedPaise: 0,
    possibleDuplicate: false,
    duplicateCandidates: [],
  });

  useRegisterOverlay(isOpen, 'canonical_group_settlement_modal', 'Settle Group Balance', () => {
    if (!isSubmitting) onClose();
  });

  const isSelfInvolved = !recordForOthers && (effectivePayerId === selfMemberId || effectiveReceiverId === selfMemberId);
  const counterparty = isSelfInvolved
    ? members.find(member => member.memberId === (effectivePayerId === selfMemberId ? effectiveReceiverId : effectivePayerId))
    : undefined;
  const debtContact = counterparty && resolveGroupDebtContact(groupId, counterparty, debts);
  const allowDebtLedger = Boolean(debtContact && !debtContact.ambiguous);

  const individualSummary = useMemo(() => {
    if (!debtContact?.contact) return undefined;
    return getDebtContactSummary(debtContact.contact, transactions);
  }, [debtContact?.contact, transactions]);

  const isPayerSelf = effectivePayerId === selfMemberId;
  const opposingNetBalance = individualSummary?.netBalance ?? 0;
  const availableOpposingPaise = isPayerSelf
    ? Math.max(0, Math.round(opposingNetBalance * 100))
    : Math.max(0, Math.round(-opposingNetBalance * 100));

  const hasOpposingDebt = allowDebtLedger && availableOpposingPaise > 0;
  const isDebtLedger = accountId === SYSTEM_DEBT_ACCOUNT_ID;
  const maxAllowedAdjustmentPaise = isDebtLedger
    ? Math.min(reviewState.maxAllowedPaise, availableOpposingPaise)
    : reviewState.maxAllowedPaise;

  const eligibleAccounts = useMemo(() => accounts.filter(account =>
    !account.isArchived && (account.id === SYSTEM_DEBT_ACCOUNT_ID ? hasOpposingDebt
      : !account.isSystemDebtAccount && !account.isSystemLoanAccount && account.type !== 'debt')
  ).map(account => account.id === SYSTEM_DEBT_ACCOUNT_ID ? { ...account, name: 'Debt Ledger (Non-cash)' } : account),
  [accounts, hasOpposingDebt]);

  // Reset form state cleanly each time modal opens for a target group/pair
  useEffect(() => {
    if (!isOpen) return;
    setAmount(initialAmountRupees || '');
    setDate(toInputDate(new Date()));
    setAccountId('');
    setNote('Settle group balance');
    setSettlementId(`set_${crypto.randomUUID()}`);
    setConfirmDistinctPayment(false);
    setConfirmedAdjustment('');
    setRecordForOthers(false);
    setSelectedPayer(payerMemberId);
    setSelectedReceiver(receiverMemberId);
  }, [isOpen, groupId, payerMemberId, receiverMemberId, initialAmountRupees]);

  // Reset duplicate-confirmation acknowledgement when amount/date change
  useEffect(() => {
    setConfirmDistinctPayment(false);
  }, [amount, date, effectivePayerId, effectiveReceiverId]);

  // Live canonical review against integer-paise group balance engine with debounce
  useEffect(() => {
    if (!isOpen || !groupId || !effectivePayerId || !effectiveReceiverId) return;
    let cancelled = false;
    setReviewState(prev => ({ ...prev, loading: true }));

    const parsed = parseFloat(amount);
    const effectiveAmount = !isNaN(parsed) && parsed > 0 ? amount : '0';

    const timer = setTimeout(() => {
      reviewSettlement(groupId, effectivePayerId, effectiveReceiverId, effectiveAmount, date)
        .then(res => {
          if (cancelled) return;
          setReviewState({
            loading: false,
            valid: res.valid,
            error: res.error,
            maxAllowedPaise: res.maxAllowedPaise,
            suggestedPaise: res.suggestedPaise,
            possibleDuplicate: res.possibleDuplicate,
            duplicateCandidates: res.duplicateCandidates,
          });
        })
        .catch(err => {
          if (cancelled) return;
          setReviewState({
            loading: false,
            valid: false,
            error: err?.message || 'Unable to validate group balance.',
            maxAllowedPaise: 0,
            suggestedPaise: 0,
            possibleDuplicate: false,
            duplicateCandidates: [],
          });
        });
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, groupId, effectivePayerId, effectiveReceiverId, amount, date, reviewSettlement]);

  if (!isOpen) return null;

  const payerName = members.find(m => m.memberId === effectivePayerId)?.displayName || 'Payer';
  const receiverName = members.find(m => m.memberId === effectiveReceiverId)?.displayName || 'Receiver';
  const parsedAmount = parseFloat(amount);
  const amountPaise = !isNaN(parsedAmount) && parsedAmount > 0 ? rupeesToPaise(parsedAmount) : 0;
  const isExceedingOpposingDebt = isDebtLedger && amountPaise > availableOpposingPaise;
  const isOverpayment = amountPaise > 0 && (
    (reviewState.maxAllowedPaise >= 0 && amountPaise > reviewState.maxAllowedPaise) || isExceedingOpposingDebt
  );
  const hasDuplicates = reviewState.possibleDuplicate && reviewState.duplicateCandidates.length > 0;
  const duplicateBlocked = hasDuplicates && !confirmDistinctPayment;
  const adjustmentKey = JSON.stringify([settlementId, accountId, effectivePayerId, effectiveReceiverId, amountPaise, date, debtContact?.id]);
  const adjustmentConfirmed = confirmedAdjustment === adjustmentKey;

  const canSubmit =
    !isSubmitting &&
    !reviewState.loading &&
    amountPaise > 0 &&
    reviewState.valid &&
    !isOverpayment &&
    !duplicateBlocked &&
    (!isDebtLedger || (hasOpposingDebt && adjustmentConfirmed)) &&
    (!isSelfInvolved || !accountId || eligibleAccounts.some(account => account.id === accountId));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    setIsSubmitting(true);
    try {
      const latest = await reviewSettlement(groupId, effectivePayerId, effectiveReceiverId, amount, date);
      if (!latest.valid) {
        setReviewState({
          loading: false,
          valid: latest.valid,
          error: latest.error,
          maxAllowedPaise: latest.maxAllowedPaise,
          suggestedPaise: latest.suggestedPaise,
          possibleDuplicate: latest.possibleDuplicate,
          duplicateCandidates: latest.duplicateCandidates,
        });
        showToast(latest.error || 'Settlement exceeds remaining group balance.', 'error');
        setIsSubmitting(false);
        return;
      }
      if ((latest.possibleDuplicate || latest.duplicateCandidates.length > 0) && !confirmDistinctPayment) {
        setReviewState({
          loading: false,
          valid: latest.valid,
          error: latest.error,
          maxAllowedPaise: latest.maxAllowedPaise,
          suggestedPaise: latest.suggestedPaise,
          possibleDuplicate: latest.possibleDuplicate,
          duplicateCandidates: latest.duplicateCandidates,
        });
        showToast('A matching settlement already exists. Link to it or confirm this is a distinct payment.', 'info');
        setIsSubmitting(false);
        return;
      }

      const recordedId = await createSettlement({
        groupId,
        settlementId,
        payerUID: effectivePayerId,
        payerName,
        receiverUID: effectiveReceiverId,
        receiverName,
        amountRupees: amount,
        date,
        note: note.trim() || undefined,
        paymentIntent: isSelfInvolved && accountId ? {
          accountId,
          ...(isDebtLedger && counterparty && debtContact && adjustmentConfirmed
            ? { debtLedgerAdjustment: { counterpartyMemberId: counterparty.memberId, debtId: debtContact.id } }
            : {}),
        } : undefined,
      });

      const selectedAccount = isSelfInvolved ? accountId : '';
      const postingSaved = !selectedAccount || await verifySettlementPosting(groupId, recordedId, selectedAccount);
      if (postingSaved) {
        showToast('Group settlement recorded', 'success');
      } else {
        showToast('Group settlement recorded. The selected account posting is unconfirmed on this device.', 'info');
      }
      onSettled?.();
      onClose();
    } catch (err: any) {
      showToast(`Failed to record settlement: ${err?.message || 'Error'}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <KeyboardAwareDialog
      labelledBy={titleId}
      backdropClassName="z-70 bg-black/60 backdrop-blur-xs"
      panelClassName="max-w-md max-h-[min(100%,92vh)] bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800"
      onBackdropClick={() => {
        if (!isSubmitting) onClose();
      }}
    >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 id={titleId} className="text-base font-extrabold text-slate-900 dark:text-white truncate">
              Settle Group Balance
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {groupName} · {payerName} → {receiverName}
            </p>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="keyboard-aware-scroll overflow-y-auto overscroll-contain p-5 space-y-4">
          {/* Authoritative Cap Info */}
          <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400 font-medium">
              {isDebtLedger ? 'Max Non-Cash Adjustment' : 'Maximum Allowed Settlement'}
            </span>
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-slate-900 dark:text-white tabular-nums">
                {reviewState.loading ? 'Checking...' : formatPaiseINR(maxAllowedAdjustmentPaise)}
              </span>
              {!reviewState.loading && maxAllowedAdjustmentPaise > 0 && (
                <button
                  type="button"
                  onClick={() => setAmount(paiseToRupees(maxAllowedAdjustmentPaise).toFixed(2))}
                  className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold text-[11px] hover:bg-emerald-100 cursor-pointer"
                >
                  Max
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Settlement Amount (₹)
            </label>
            <input
              type="number"
              step="0.01"
              inputMode="decimal"
              required
              min="0.01"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 rounded-xl text-lg font-extrabold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 focus:outline-hidden focus:border-emerald-500 tabular-nums"
            />
          </div>

          {/* Strict Overpayment / Balance Validation Block */}
          {!reviewState.loading && amountPaise > 0 && (!reviewState.valid || isOverpayment) && (
            <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-900/60 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">Overpayment / Invalid Settlement Blocked</p>
                <p>
                  {isExceedingOpposingDebt
                    ? `Adjustment amount (${formatPaiseINR(amountPaise)}) exceeds available opposing Individual Debt (${formatPaiseINR(availableOpposingPaise)}).`
                    : (reviewState.error || 'Settlement exceeds remaining group balance.')}
                </p>
              </div>
            </div>
          )}

          {/* Possible Duplicate Settlement Warning + Link Existing vs Confirm Distinct */}
          {hasDuplicates && reviewState.valid && (
            <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 space-y-2.5 text-xs text-amber-900 dark:text-amber-200">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <p className="font-bold">Possible Duplicate Settlement Detected</p>
                  <p className="text-[11px] leading-relaxed">
                    A confirmed payment of{' '}
                    <strong className="tabular-nums">{formatPaiseINR(reviewState.duplicateCandidates[0].amountPaise)}</strong>{' '}
                    on <strong>{formatDate(reviewState.duplicateCandidates[0].date || date)}</strong> already exists between these members.
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                {onSwitchToLinkExisting && (
                  <button
                    type="button"
                    onClick={() => onSwitchToLinkExisting(reviewState.duplicateCandidates[0])}
                    className="min-h-[44px] flex-1 px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>Link to Existing Settlement</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConfirmDistinctPayment(prev => !prev)}
                  className={`min-h-[44px] flex-1 px-3 py-2 rounded-xl border font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    confirmDistinctPayment
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-amber-300 dark:border-amber-800 hover:bg-amber-100/50'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{confirmDistinctPayment ? 'Distinct Payment Confirmed' : 'Confirm Distinct Payment'}</span>
                </button>
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 p-3 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={recordForOthers} disabled={isSubmitting}
              onChange={event => setRecordForOthers(event.target.checked)} />
            Record a payment between other group members
          </label>
          {recordForOthers && (
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs font-semibold">Payer
                <select value={selectedPayer} onChange={event => {
                  const nextPayer = event.target.value;
                  setSelectedPayer(nextPayer);
                  if (selectedReceiver === nextPayer) {
                    setSelectedReceiver(eligibleMembers.find(member => member.memberId !== nextPayer)?.memberId ?? '');
                  }
                }} className="mt-1 w-full min-h-[44px] rounded-xl border bg-slate-50 p-2 dark:bg-slate-800">
                  {eligibleMembers.map(member => <option key={member.memberId} value={member.memberId}>{member.displayName}</option>)}
                </select>
              </label>
              <label className="text-xs font-semibold">Receiver
                <select value={selectedReceiver} onChange={event => setSelectedReceiver(event.target.value)} className="mt-1 w-full min-h-[44px] rounded-xl border bg-slate-50 p-2 dark:bg-slate-800">
                  {eligibleMembers.filter(member => member.memberId !== selectedPayer).map(member => <option key={member.memberId} value={member.memberId}>{member.displayName}</option>)}
                </select>
              </label>
              <p className="col-span-2 text-slate-500">Recorded by you as a group ledger payment. No personal account or Individual Debt will be changed.</p>
            </div>
          )}

          {isSelfInvolved && (
            <>
              <SettlementAccountField
                key={settlementId}
                accounts={eligibleAccounts}
                accountId={accountId}
                label={effectivePayerId === selfMemberId ? 'Paid from Local Account' : 'Received into Local Account'}
                onChange={setAccountId}
                disabled={isSubmitting}
                allowLedgerOnly
                allowSystemDebtAccount={allowDebtLedger}
              />
              {debtContact?.ambiguous && (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Merge the contacts linked to this member to use Debt Ledger.
                </p>
              )}
              {!debtContact?.ambiguous && !hasOpposingDebt && (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Adjust Against Individual Debt is unavailable because no matching opposing Individual Debt balance was found. Bank / Cash and Group Ledger Only remain available.
                </p>
              )}
              {isDebtLedger && counterparty && (
                <label className="flex items-start gap-2 rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-950 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-100">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={adjustmentConfirmed}
                    disabled={isSubmitting}
                    onChange={event => setConfirmedAdjustment(event.target.checked ? adjustmentKey : '')}
                  />
                  <span>
                    I confirm this non-cash arrangement with {debtContact?.contact?.personName || counterparty.displayName}.
                    {' '}Move {formatPaiseINR(amountPaise)} to Individual Debt as an amount
                    {' '}{effectivePayerId === selfMemberId ? 'payable to' : 'receivable from'} this contact.
                    No bank or cash movement will be recorded.
                  </span>
                </label>
              )}
            </>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Date</label>
              <input
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 bg-slate-50 dark:bg-slate-800 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Note</label>
              <input
                type="text"
                maxLength={500}
                value={note}
                onChange={e => setNote(e.target.value)}
                placeholder={isDebtLedger ? 'Optional arrangement note' : 'e.g. UPI / Cash'}
                className="w-full min-h-[44px] px-3 py-2 bg-slate-50 dark:bg-slate-800 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
              />
            </div>
          </div>

          <div className="pt-2 flex gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="min-h-[44px] flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="min-h-[44px] flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{isSubmitting ? 'Recording...' : 'Record Settlement'}</span>
            </button>
          </div>
        </form>
    </KeyboardAwareDialog>
  );
};
