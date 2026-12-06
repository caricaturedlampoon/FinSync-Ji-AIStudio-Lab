import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Loader2,
  X,
} from 'lucide-react';
import { useAppActions, useAppData } from '../../context/AppContext';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { formatPaiseINR, type GroupMember, type SettlementRecord } from '../../types/groupExpense';
import { formatDate, getDebtContactSummary, SYSTEM_DEBT_ACCOUNT_ID } from '../../utils/formatters';
import { groupPostingKey } from '../../utils/groupAccountingProjection';
import { resolveGroupDebtContact } from '../../utils/groupDebtContact';

export interface NonCashReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  groupId: string;
  groupName: string;
  settlement: SettlementRecord | null;
  members: GroupMember[];
  selfMemberId: string;
  uid: string;
  onResolved?: () => void;
}

export const NonCashReviewModal: React.FC<NonCashReviewModalProps> = ({
  isOpen,
  onClose,
  groupId,
  groupName,
  settlement,
  members,
  selfMemberId,
  uid,
  onResolved,
}) => {
  const { debts, transactions, groupSettlementLinks } = useAppData();
  const { attributeGroupSettlementToLocalAccount, unlinkGroupSettlementFromTransaction, showToast } = useAppActions();
  const [isSaving, setIsSaving] = useState(false);

  useRegisterOverlay(isOpen, 'non_cash_review_modal', 'Review Non-Cash Settlement', () => {
    if (!isSaving) onClose();
  });

  const postingKey = settlement ? groupPostingKey(uid, groupId, 'settlement', settlement.id) : '';
  const localLink = postingKey ? groupSettlementLinks?.[postingKey] : undefined;

  const counterparty = useMemo(() => {
    if (!settlement) return undefined;
    const isPayerSelf = settlement.payerUID === selfMemberId;
    const targetId = isPayerSelf ? settlement.receiverUID : settlement.payerUID;
    return members.find(m => m.memberId === targetId);
  }, [settlement, selfMemberId, members]);

  const debtContact = useMemo(() => {
    if (!counterparty) return undefined;
    return resolveGroupDebtContact(groupId, counterparty, debts);
  }, [groupId, counterparty, debts]);

  const individualSummary = useMemo(() => {
    if (!debtContact?.contact) return undefined;
    return getDebtContactSummary(debtContact.contact, transactions);
  }, [debtContact?.contact, transactions]);

  const isPayerSelf = settlement?.payerUID === selfMemberId;
  const opposingNetBalance = individualSummary?.netBalance ?? 0;
  const availableOpposingPaise = isPayerSelf
    ? Math.max(0, Math.round(opposingNetBalance * 100))
    : Math.max(0, Math.round(-opposingNetBalance * 100));

  const requestedPaise = settlement?.amountPaise ?? 0;
  const applicablePaise = Math.min(requestedPaise, availableOpposingPaise);
  const isInsufficient = availableOpposingPaise < requestedPaise;

  if (!isOpen || !settlement) return null;

  const handleApplyAdjustment = async () => {
    if (applicablePaise <= 0 || !debtContact?.contact || !counterparty) {
      showToast('No eligible opposing Individual Debt available to apply.', 'error');
      return;
    }
    setIsSaving(true);
    try {
      await attributeGroupSettlementToLocalAccount({
        settlement: {
          settlementId: settlement.id,
          groupId,
          groupName,
          fromMember: { memberId: settlement.payerUID, displayName: settlement.payerName },
          toMember: { memberId: settlement.receiverUID, displayName: settlement.receiverName },
          amount: settlement.amountPaise / 100,
          date: settlement.date || formatDate(new Date(settlement.createdAt).toISOString()),
          createdAt: new Date(settlement.createdAt).toISOString(),
          classification: 'non_cash_adjustment',
          projection: { key: postingKey, accountUid: uid, memberId: selfMemberId, inactive: false, version: 'v1' },
        },
        accountId: SYSTEM_DEBT_ACCOUNT_ID,
        date: settlement.date || formatDate(new Date(settlement.createdAt).toISOString()),
        note: `Group Settlement Adjustment · ${groupName}`,
        debtLedgerAdjustment: {
          counterpartyMemberId: counterparty.memberId,
          debtId: debtContact.contact.id,
          amountPaise: applicablePaise,
        },
      });
      showToast('Non-cash adjustment applied to Individual Debt', 'success');
      onResolved?.();
      onClose();
    } catch (err: any) {
      showToast(`Failed to apply adjustment: ${err?.message || 'Error'}`, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleAcknowledgeUnlinked = async () => {
    setIsSaving(true);
    try {
      await unlinkGroupSettlementFromTransaction({
        postingKey,
        settlementId: settlement.id,
      });
      showToast('Settlement review acknowledged (kept unlinked)', 'info');
      onResolved?.();
      onClose();
    } catch (err: any) {
      showToast(`Failed to update link: ${err?.message || 'Error'}`, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-70 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => { if (!isSaving) onClose(); }}
    >
      <div
        className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
              Review Non-Cash Settlement
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {groupName} · {counterparty?.displayName || 'Counterparty'}
            </p>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1">
              <p className="font-bold">Automatic Adjustment Requires Review</p>
              <p>
                {!debtContact?.contact
                  ? 'No matching Individual Debt contact found for ' + (counterparty?.displayName || 'this member') + '.'
                  : isInsufficient
                  ? `Available opposing Individual Debt (${formatPaiseINR(availableOpposingPaise)}) is less than the requested group settlement (${formatPaiseINR(requestedPaise)}).`
                  : 'Review this non-cash settlement to confirm or keep unlinked.'}
              </p>
            </div>
          </div>

          <div className="space-y-2 p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60 text-xs">
            <div className="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Settlement Amount</span>
              <span className="font-extrabold text-slate-900 dark:text-white tabular-nums">{formatPaiseINR(requestedPaise)}</span>
            </div>
            <div className="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Available Opposing Debt</span>
              <span className="font-extrabold text-slate-900 dark:text-white tabular-nums">{formatPaiseINR(availableOpposingPaise)}</span>
            </div>
            {applicablePaise > 0 && (
              <div className="flex justify-between text-emerald-700 dark:text-emerald-300 font-bold border-t border-slate-200 dark:border-slate-700 pt-1.5">
                <span>Applicable Non-Cash Adjustment</span>
                <span className="tabular-nums">{formatPaiseINR(applicablePaise)}</span>
              </div>
            )}
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            The shared group settlement remains 100% valid. Applying a manual adjustment updates your local Individual Debt. Acknowledging keeps your personal debt unchanged.
          </p>

          <div className="pt-2 flex flex-col gap-2">
            {applicablePaise > 0 && (
              <button
                type="button"
                disabled={isSaving}
                onClick={handleApplyAdjustment}
                className="min-h-[44px] w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                <span>Apply Non-Cash Adjustment ({formatPaiseINR(applicablePaise)})</span>
              </button>
            )}

            <button
              type="button"
              disabled={isSaving}
              onClick={handleAcknowledgeUnlinked}
              className="min-h-[44px] w-full py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center gap-2 cursor-pointer"
            >
              <CheckSquare className="w-4 h-4 text-slate-500" />
              <span>Acknowledge & Keep Unlinked</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
