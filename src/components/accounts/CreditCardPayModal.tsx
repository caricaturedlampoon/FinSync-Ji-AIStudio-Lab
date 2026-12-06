import React, { useState, useEffect, useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { Account } from '../../types';
import { AccountAvatar } from '../common/AccountAvatar';
import { AccountSelectFullScreenModal } from '../common/AccountSelectFullScreenModal';
import { formatINR, toInputDate } from '../../utils/formatters';
import { X, ArrowLeft, Check, Calendar, ChevronDown } from 'lucide-react';
import { MaterialDatePickerDialog, formatToM3Date } from '../common/MaterialDatePickerDialog';
import { useRegisterOverlay } from '../../navigation/NavigationContext';

interface CreditCardPayModalProps {
  cardAccount: Account;
  isOpen: boolean;
  initialAmount?: number;
  onClose: () => void;
}

export const CreditCardPayModal: React.FC<CreditCardPayModalProps> = ({
  cardAccount,
  isOpen,
  initialAmount,
  onClose,
}) => {
  useRegisterOverlay(isOpen, 'credit_card_pay_modal', 'Pay Credit Card Bill', onClose);

  const { accounts, payCreditCardBill } = useApp();

  // Due amount is the negative balance on the credit card (e.g., balance = -14500 means due = 14500)
  const fullDueAmount = Math.max(0, -cardAccount.balance);
  const eligiblePayingAccounts = useMemo(
    () =>
      accounts.filter(
        (a) =>
          a.id !== cardAccount.id &&
          a.type !== 'credit' &&
          a.type !== 'debt' &&
          !a.isArchived &&
          !a.isLocked
      ),
    [accounts, cardAccount.id]
  );

  const hasCustomInitial =
    initialAmount !== undefined && initialAmount > 0 && Math.abs(initialAmount - fullDueAmount) > 0.01;

  const [paymentType, setPaymentType] = useState<'full' | 'custom'>(hasCustomInitial ? 'custom' : 'full');
  const [customAmount, setCustomAmount] = useState<string>(
    (hasCustomInitial ? initialAmount! : fullDueAmount).toString()
  );
  const [payingAccountId, setPayingAccountId] = useState<string>(
    eligiblePayingAccounts.length > 0 ? eligiblePayingAccounts[0].id : ''
  );
  const [date, setDate] = useState<string>(toInputDate(new Date()));
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [isPayingAccountPickerOpen, setIsPayingAccountPickerOpen] = useState(false);
  const [note, setNote] = useState<string>('');

  const selectedPayingAccount = eligiblePayingAccounts.find((account) => account.id === payingAccountId) || eligiblePayingAccounts[0];

  useRegisterOverlay(isDatePickerOpen, 'credit_card_pay_date_picker', 'Select Payment Date', () =>
    setIsDatePickerOpen(false)
  );

  useEffect(() => {
    if (!isOpen) return;
    if (initialAmount !== undefined && initialAmount > 0 && Math.abs(initialAmount - fullDueAmount) > 0.01) {
      setPaymentType('custom');
      setCustomAmount(initialAmount.toString());
    } else {
      setPaymentType('full');
      setCustomAmount(fullDueAmount.toString());
    }
  }, [isOpen, initialAmount, fullDueAmount]);

  if (!isOpen) return null;

  const targetAmount = paymentType === 'full' ? fullDueAmount : parseFloat(customAmount) || 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (targetAmount <= 0 || !payingAccountId) return;

    payCreditCardBill({
      creditCardAccountId: cardAccount.id,
      payingAccountId,
      amount: targetAmount,
      date,
      note: note.trim() || undefined,
    });

    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] bg-white dark:bg-slate-900 flex flex-col h-screen w-screen overflow-hidden animate-in fade-in duration-150 keyboard-aware-screen keyboard-aware-overlay">
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col h-full overflow-hidden">
        {/* Fullscreen Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 pb-3.5 modal-header-safe border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shrink-0 keyboard-form-heading">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center -ml-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <AccountAvatar account={cardAccount} size="sm" />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
                Pay Credit Card Bill
              </h2>
              <p className="text-xs text-slate-400 truncate">{cardAccount.name}</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="submit"
              form="cc-pay-form"
              disabled={targetAmount <= 0}
              className="min-h-[40px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:pointer-events-none text-white text-xs font-bold shadow-xs active:scale-95 transition-all cursor-pointer"
              title="Confirm Payment"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Pay</span>
            </button>
            <button
              onClick={onClose}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <form id="cc-pay-form" onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-5 overflow-y-auto flex-1 text-xs sm:text-sm keyboard-aware-scroll overscroll-contain">
          {/* Card Summary Banner */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60 flex items-center justify-between">
            <div>
              <span className="text-[11px] text-slate-400 uppercase font-semibold block">
                Total Due Amount
              </span>
              <span className="text-xl font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                {formatINR(fullDueAmount)}
              </span>
            </div>
            {cardAccount.creditLimit && (
              <div className="text-right">
                <span className="text-[11px] text-slate-400 uppercase font-semibold block">
                  Credit Limit
                </span>
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                  {formatINR(cardAccount.creditLimit)}
                </span>
              </div>
            )}
          </div>

          {/* Payment Choice: Full Due vs Custom */}
          <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => setPaymentType('full')}
              className={`py-2 text-xs font-semibold rounded-lg transition-all ${
                paymentType === 'full'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Pay Full ({formatINR(fullDueAmount)})
            </button>
            <button
              type="button"
              onClick={() => {
                setPaymentType('custom');
                setCustomAmount(fullDueAmount > 0 ? (fullDueAmount / 2).toString() : '1000');
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition-all ${
                paymentType === 'custom'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Custom Amount
            </button>
          </div>

          {paymentType === 'custom' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Custom Payment Amount (₹)
              </label>
              <input
                type="number"
                step="any"
                min="1"
                required
                value={customAmount}
                onChange={(e) => setCustomAmount(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-bold tabular-nums text-sm focus:ring-2 focus:ring-emerald-500 outline-none"
              />
            </div>
          )}

          {/* Paying Bank Account Selector */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Pay From Bank / Wallet
            </label>
            <button
              type="button"
              onClick={() => setIsPayingAccountPickerOpen(true)}
              disabled={eligiblePayingAccounts.length === 0}
              className="w-full min-h-[48px] px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-white flex items-center justify-between gap-3 hover:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {selectedPayingAccount ? (
                <span className="flex items-center gap-2.5 min-w-0 text-left">
                  <AccountAvatar account={selectedPayingAccount} size="sm" />
                  <span className="min-w-0">
                    <span className="block font-semibold truncate">{selectedPayingAccount.name}</span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">Balance: {formatINR(selectedPayingAccount.balance)}</span>
                  </span>
                </span>
              ) : (
                <span className="text-slate-500 dark:text-slate-400">No eligible bank or wallet account</span>
              )}
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Payment Date
            </label>
            <button
              type="button"
              onClick={() => setIsDatePickerOpen(true)}
              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold flex items-center justify-between hover:border-emerald-500 cursor-pointer text-slate-900 dark:text-white"
            >
              <span className="tabular-nums">
                {date ? formatToM3Date(new Date(date)) : 'Select Date'}
              </span>
              <Calendar className="w-3.5 h-3.5 text-emerald-500 shrink-0 ml-1" />
            </button>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Payment Reference Note (Optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. NetBanking BillDesk Ref #9842"
              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs"
            />
          </div>

        </form>
        <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3 sm:px-4 flex items-center justify-end gap-2 border-t border-slate-200/80 dark:border-slate-800 shrink-0 shadow-lg z-20 modal-bottom-actions keyboard-form-actions px-4 py-3 text-xs">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit" form="cc-pay-form"
            className="px-5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl shadow-md transition-all active:scale-95 flex items-center gap-1.5"
          >
            <Check className="w-4 h-4 stroke-[2.5]" />
            <span>Confirm Payment of {formatINR(targetAmount)}</span>
          </button>
        </div>
      </div>

      <MaterialDatePickerDialog
        isOpen={isDatePickerOpen}
        onClose={() => setIsDatePickerOpen(false)}
        initialDate={date || new Date()}
        onSelect={(selectedDateObj) => {
          setDate(toInputDate(selectedDateObj));
          setIsDatePickerOpen(false);
        }}
      />
      <AccountSelectFullScreenModal
        isOpen={isPayingAccountPickerOpen}
        onClose={() => setIsPayingAccountPickerOpen(false)}
        onSelect={(account) => {
          setPayingAccountId(account.id);
          setIsPayingAccountPickerOpen(false);
        }}
        selectedAccountId={payingAccountId}
        title="Select payment account"
        subtitle="Choose a bank or wallet for this bill payment"
        accounts={eligiblePayingAccounts}
      />
    </div>
  );
};
