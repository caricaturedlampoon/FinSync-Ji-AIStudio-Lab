import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Landmark,
  Link2,
  Loader2,
  Search,
  Unlink,
  X,
  AlertTriangle,
} from 'lucide-react';
import { useAppActions, useAppData } from '../../context/AppContext';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { formatPaiseINR, paiseToRupees, type GroupMember, type SettlementRecord } from '../../types/groupExpense';
import { formatDate, formatINR, SYSTEM_DEBT_ACCOUNT_ID, toInputDate } from '../../utils/formatters';
import { groupPostingKey, readGroupPosting, type GroupSettlementPosting } from '../../utils/groupAccountingProjection';
import { SettlementAccountField } from './SettlementAccountField';

export interface SettlementBankLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  groupId: string;
  groupName: string;
  settlement: SettlementRecord | null;
  members: GroupMember[];
  selfMemberId: string;
  uid: string;
}

export const SettlementBankLinkModal: React.FC<SettlementBankLinkModalProps> = ({
  isOpen,
  onClose,
  groupId,
  groupName,
  settlement,
  members,
  selfMemberId,
  uid,
}) => {
  const { accounts, transactions, groupSettlementLinks } = useAppData();
  const {
    attributeGroupSettlementToLocalAccount,
    linkGroupSettlementToExistingTransaction,
    unlinkGroupSettlementFromTransaction,
    isGroupExpenseLinkedTransaction,
    showToast,
  } = useAppActions();

  const [mode, setMode] = useState<'account' | 'existing_tx'>('account');
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [selectedTxId, setSelectedTxId] = useState('');
  const [txSearch, setTxSearch] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useRegisterOverlay(isOpen, 'settlement_bank_link_modal', 'Link Settlement to Passbook', () => {
    if (!isSaving) onClose();
  });

  const eligibleAccounts = useMemo(
    () => accounts.filter(a => !a.isArchived && !a.isSystemDebtAccount && !a.isSystemLoanAccount && a.type !== 'debt'),
    [accounts],
  );

  const postingKey = settlement ? groupPostingKey(uid, groupId, 'settlement', settlement.id) : '';
  const isDebtLedgerAdjustment = transactions.some(tx => tx.groupPostingKey === postingKey && tx.groupSettlementAdjustmentPaise !== undefined);
  const currentLocalLink = postingKey ? groupSettlementLinks?.[postingKey] : undefined;
  const currentLinkedTx = useMemo(() => {
    if (!settlement) return undefined;
    return transactions.find(
      tx =>
        (currentLocalLink?.transactionId && tx.id === currentLocalLink.transactionId) ||
        ((tx.groupPostingKey === postingKey || tx.groupSettlementId === settlement.id) &&
          (tx.isHistoricalGroupPayment || tx.linkedExistingSettlement)),
    );
  }, [transactions, postingKey, settlement, currentLocalLink?.transactionId]);
  const hasDiscrepancy = Boolean(currentLinkedTx?.tags?.includes('SharedSettlementDiffers'));

  const settlementRupees = settlement ? paiseToRupees(settlement.amountPaise) : 0;

  const eligibleTransactions = useMemo(() => {
    if (!settlement) return [];
    const settlementDate = settlement.date || toInputDate(new Date(settlement.createdAt || Date.now()));
    const q = txSearch.trim().toLowerCase();

    return transactions
      .filter(tx => {
        if (tx.debtId) return false;
        if (
          isGroupExpenseLinkedTransaction(tx) &&
          tx.groupSettlementId !== settlement.id &&
          tx.groupPostingKey !== postingKey
        ) {
          return false;
        }
        if (tx.fromAccountId === SYSTEM_DEBT_ACCOUNT_ID && (!tx.toAccountId || tx.toAccountId === SYSTEM_DEBT_ACCOUNT_ID)) {
          return false;
        }
        // Hide auto-generated group settlement entries unless it's an existing user tx
        if (tx.id.startsWith('tx_group_settlement_') && !tx.linkedExistingSettlement) {
          return false;
        }
        if (!q) return true;
        return (
          (tx.note || '').toLowerCase().includes(q) ||
          (tx.fromAccountName || '').toLowerCase().includes(q) ||
          (tx.toAccountName || '').toLowerCase().includes(q) ||
          tx.date.includes(q) ||
          tx.amount.toString().includes(q)
        );
      })
      .sort((a, b) => {
        const aLinked = a.id === currentLinkedTx?.id ? 1 : 0;
        const bLinked = b.id === currentLinkedTx?.id ? 1 : 0;
        if (aLinked !== bLinked) return bLinked - aLinked;

        const aExact = Math.abs(a.amount - settlementRupees) < 0.01 ? 1 : 0;
        const bExact = Math.abs(b.amount - settlementRupees) < 0.01 ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;

        const aSameDate = a.date === settlementDate ? 1 : 0;
        const bSameDate = b.date === settlementDate ? 1 : 0;
        if (aSameDate !== bSameDate) return bSameDate - aSameDate;

        return b.date.localeCompare(a.date);
      });
  }, [transactions, settlement, postingKey, txSearch, isGroupExpenseLinkedTransaction, currentLinkedTx?.id, settlementRupees]);

  useEffect(() => {
    if (!isOpen || !settlement) return;
    if (currentLocalLink?.mode === 'existing_tx' || currentLinkedTx?.linkedExistingSettlement) {
      setMode('existing_tx');
      setSelectedTxId(currentLocalLink?.transactionId || currentLinkedTx?.id || '');
      setSelectedAccountId(eligibleAccounts[0]?.id || '');
    } else {
      setMode('account');
      setSelectedAccountId(currentLocalLink?.accountId || currentLinkedTx?.fromAccountId || eligibleAccounts[0]?.id || '');
      setSelectedTxId('');
    }
    setTxSearch('');
  }, [isOpen, settlement?.id, currentLocalLink?.mode, currentLocalLink?.accountId, currentLocalLink?.transactionId, currentLinkedTx?.id, currentLinkedTx?.linkedExistingSettlement, currentLinkedTx?.fromAccountId, eligibleAccounts]);

  if (!isOpen || !settlement) return null;

  const isPayer = settlement.payerUID === selfMemberId;
  const isReceiver = settlement.receiverUID === selfMemberId;
  const hasEligibleAccount = eligibleAccounts.some(account => account.id === selectedAccountId);
  const payerName =
    settlement.payerName ||
    members.find(m => m.memberId === settlement.payerUID)?.displayName ||
    'Payer';
  const receiverName =
    settlement.receiverName ||
    members.find(m => m.memberId === settlement.receiverUID)?.displayName ||
    'Receiver';
  const displayDate = settlement.date || toInputDate(new Date(settlement.createdAt || Date.now()));

  const buildPosting = async (): Promise<GroupSettlementPosting> => {
    try {
      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const read = await readGroupPosting(repo, uid, {
        groupId,
        entityKind: 'settlement',
        entityId: settlement.id,
      });
      if (read && 'settlement' in read) {
        return read.settlement;
      }
    } catch {
      // Fallback below constructs compatible canonical posting from props
    }
    return {
      settlementId: settlement.id,
      groupId,
      groupName,
      fromMember: { memberId: settlement.payerUID, displayName: payerName },
      toMember: { memberId: settlement.receiverUID, displayName: receiverName },
      amount: settlementRupees,
      date: displayDate,
      createdAt: new Date(settlement.createdAt || Date.now()).toISOString(),
      note: settlement.note,
      projection: {
        key: postingKey,
        accountUid: uid,
        memberId: selfMemberId,
        inactive: settlement.status !== 'confirmed',
        version: JSON.stringify([1, [], settlement.status !== 'confirmed', []]),
      },
    };
  };

  const handleSave = async () => {
    if (isDebtLedgerAdjustment) {
      showToast('This settlement is already recorded in Debt Ledger as a non-cash adjustment.', 'info');
      return;
    }
    if (!isPayer && !isReceiver) {
      showToast('You can only link personal accounts to settlements you paid or received.', 'error');
      return;
    }
    setIsSaving(true);
    try {
      const posting = await buildPosting();
      if (posting.debtLedgerAdjustment) {
        showToast('This settlement is already recorded in Debt Ledger as a non-cash adjustment.', 'info');
        return;
      }
      if (mode === 'account') {
        if (!hasEligibleAccount) {
          showToast('Choose a bank, cash, wallet, or card account.', 'error');
          setIsSaving(false);
          return;
        }
        attributeGroupSettlementToLocalAccount({
          settlement: posting,
          accountId: selectedAccountId,
          date: displayDate,
          note: settlement.note,
        });
        showToast('Passbook account linked to settlement.', 'success');
      } else {
        if (!selectedTxId) {
          showToast('Select an existing Passbook transaction to link.', 'error');
          setIsSaving(false);
          return;
        }
        linkGroupSettlementToExistingTransaction({
          settlement: posting,
          transactionId: selectedTxId,
        });
        showToast('Existing Passbook transaction linked without duplicate entry.', 'success');
      }
      onClose();
    } catch (err: any) {
      showToast(err?.message || 'Unable to link Passbook record.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleUnlink = () => {
    setIsSaving(true);
    try {
      unlinkGroupSettlementFromTransaction({
        postingKey,
        settlementId: settlement.id,
      });
      showToast('Passbook link removed.', 'info');
      onClose();
    } catch (err: any) {
      showToast(err?.message || 'Unable to unlink Passbook entry.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-70 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!isSaving) onClose();
      }}
    >
      <div
        className="w-full max-w-lg max-h-[90vh] flex flex-col bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
              Link Settlement to Personal Passbook
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {groupName} · {payerName} → {receiverName} ({formatPaiseINR(settlement.amountPaise)})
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

        <div className="p-5 overflow-y-auto space-y-4">
          {!isPayer && !isReceiver ? (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>This settlement is between two other group members and does not affect your personal bank or cash passbook.</span>
            </div>
          ) : (
            <>
              {(currentLinkedTx || currentLocalLink) && (
                <div
                  className={`p-3.5 rounded-2xl flex items-center justify-between gap-3 border ${
                    hasDiscrepancy
                      ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800/70'
                      : 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-900/50'
                  }`}
                >
                  <div className="min-w-0">
                    <p
                      className={`text-xs font-bold flex items-center gap-1.5 ${
                        hasDiscrepancy
                          ? 'text-amber-900 dark:text-amber-200'
                          : 'text-emerald-900 dark:text-emerald-200'
                      }`}
                    >
                      {hasDiscrepancy ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      )}
                      <span>
                        {hasDiscrepancy
                          ? 'Shared settlement differs from linked Passbook entry'
                          : currentLinkedTx?.linkedExistingSettlement || currentLocalLink?.mode === 'existing_tx'
                          ? 'Linked to existing Passbook transaction'
                          : 'Attributed to local Passbook account'}
                      </span>
                    </p>
                    <p
                      className={`text-[11px] truncate mt-0.5 ${
                        hasDiscrepancy
                          ? 'text-amber-800 dark:text-amber-300'
                          : 'text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {currentLinkedTx
                        ? `${formatDate(currentLinkedTx.date)} · ${formatINR(currentLinkedTx.amount)} · ${currentLinkedTx.note || currentLinkedTx.fromAccountName}`
                        : currentLocalLink?.accountId}
                    </p>
                    {hasDiscrepancy && currentLinkedTx && (
                      <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-1">
                        Shared record is {formatPaiseINR(settlement.amountPaise)} ({settlement.status}), while Passbook entry is{' '}
                        {formatINR(currentLinkedTx.amount)}. Review, relink, or unlink below.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={handleUnlink}
                    className={`min-h-[44px] px-3 rounded-xl bg-white dark:bg-slate-900 border text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-1 shrink-0 cursor-pointer ${
                      hasDiscrepancy
                        ? 'border-amber-300 dark:border-amber-800'
                        : 'border-emerald-200 dark:border-emerald-800'
                    }`}
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>Unlink</span>
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-2xl">
                <button
                  type="button"
                  onClick={() => setMode('account')}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    mode === 'account'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Landmark className="w-4 h-4" />
                  <span>Select Local Account</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('existing_tx')}
                  className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    mode === 'existing_tx'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Link2 className="w-4 h-4" />
                  <span>Link Existing Tx</span>
                </button>
              </div>

              {mode === 'account' ? (
                <div className="space-y-2.5">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {isPayer
                      ? 'Choose which local account you paid this settlement from. Creates one transfer entry and preserves linkage across syncs.'
                      : 'Choose which local account received this settlement. Creates one transfer entry and preserves linkage across syncs.'}
                  </p>
                  {eligibleAccounts.length === 0 ? (
                    <div className="p-4 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-500 text-center">
                      No active bank, cash, wallet, or card accounts available.
                    </div>
                  ) : (
                    <SettlementAccountField
                      key={settlement.id}
                      accounts={eligibleAccounts}
                      accountId={selectedAccountId}
                      label={isPayer ? 'Paid from Local Account' : 'Received into Local Account'}
                      disabled={isSaving}
                      onChange={setSelectedAccountId}
                    />
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Attach an existing Passbook transaction (e.g. a UPI transfer you already logged) without creating any duplicate bank movement.
                  </p>
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={txSearch}
                      onChange={e => setTxSearch(e.target.value)}
                      placeholder="Search by note, account, date, or amount..."
                      className="w-full pl-9 pr-3 py-2.5 bg-slate-100 dark:bg-slate-800 rounded-xl text-xs font-medium text-slate-900 dark:text-white outline-none border border-transparent focus:border-emerald-500"
                    />
                  </div>
                  {eligibleTransactions.length === 0 ? (
                    <div className="p-4 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-500 text-center">
                      No unlinked personal Passbook transactions found.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-60 overflow-y-auto">
                      {eligibleTransactions.slice(0, 40).map(tx => {
                        const selected = selectedTxId === tx.id;
                        const exactAmount = Math.abs(tx.amount - settlementRupees) < 0.01;
                        return (
                          <button
                            key={tx.id}
                            type="button"
                            onClick={() => setSelectedTxId(tx.id)}
                            className={`w-full min-h-[44px] p-3 rounded-2xl border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                              selected
                                ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                                : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 hover:border-slate-300 dark:hover:border-slate-700'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                  {tx.note || tx.categoryName || tx.type}
                                </p>
                                {exactAmount && (
                                  <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                                    Exact match
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500 truncate">
                                {formatDate(tx.date)} · {tx.fromAccountName}
                                {tx.toAccountName ? ` → ${tx.toAccountName}` : ''}
                              </p>
                            </div>
                            <span className="text-xs font-extrabold text-slate-900 dark:text-white tabular-nums shrink-0">
                              {formatINR(tx.amount)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
          >
            Cancel
          </button>
          {(isPayer || isReceiver) && (
            <button
              type="button"
              disabled={
                isSaving ||
                (mode === 'account' && !hasEligibleAccount) ||
                (mode === 'existing_tx' && !selectedTxId)
              }
              onClick={handleSave}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
              <span>{mode === 'account' ? 'Attribute to Account' : 'Link Existing Transaction'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
