import React from 'react';
import { ExpenseGroup, GroupExpense } from '@src/types/index';
import type { GroupMember } from '@src/types/groupExpense';
import { useSplitWeb, useRegisterWebOverlay } from '../../context/SplitWebContext';
import { formatINR } from '@src/utils/formatters';
import { openDirectMessageApp } from '@src/utils/smsHelper';
import {
  getMemberDisplayName,
  SimplifiedDebtTransfer,
} from '@src/utils/groupExpenseEngine';
import {
  X,
  Share2,
  MessageCircle,
  MessageSquare,
} from 'lucide-react';

interface GroupShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  group: ExpenseGroup;
  expense?: GroupExpense | null;
  settlement?: SimplifiedDebtTransfer | null;
  activeMembers?: GroupMember[];
  userProfileName?: string;
}

export const GroupShareModal: React.FC<GroupShareModalProps> = ({
  isOpen,
  onClose,
  group,
  expense,
  settlement,
  activeMembers = [],
  userProfileName = 'You',
}) => {
  const { showToast } = useSplitWeb();

  useRegisterWebOverlay(
    isOpen && Boolean(group) && Boolean(expense || settlement),
    'group_share_modal',
    'Share Group Details',
    onClose
  );

  if (!isOpen || !group || (!expense && !settlement)) return null;

  const cleanPhone = (phone?: string) => {
    if (!phone) return '';
    let digits = phone.replace(/[^0-9]/g, '');
    if (digits.length === 10) {
      digits = '91' + digits;
    }
    return digits;
  };

  let messageText = '';
  let modalTitle = 'Share Group Details';

  if (expense) {
    modalTitle = `Share Expense: ${expense.title}`;
    const payerText =
      expense.payers && expense.payers.length > 1
        ? expense.payers
            .map((p) => `${p.displayName || getMemberDisplayName(p.uid, [], userProfileName, activeMembers)} (${formatINR(p.amountPaise / 100)})`)
            .join(', ')
        : getMemberDisplayName(expense.paidBy, [], userProfileName, activeMembers);

    messageText = [
      `*${group.name}*`,
      `Expense: ${expense.title}`,
      `Total Amount: ${formatINR(expense.totalAmount)}`,
      `Paid by: ${payerText}`,
      '',
      'Split Breakdown:',
      ...expense.splits.map((s) => {
        const name = getMemberDisplayName(s.memberId, [], userProfileName, activeMembers);
        return `- ${name}: ${formatINR(s.amount)}`;
      }),
      expense.note ? `\nNote: ${expense.note}` : '',
      '',
      'Shared via FinSync Ji Split Expenses',
    ]
      .filter((line) => line !== undefined)
      .join('\n');
  } else if (settlement) {
    modalTitle = 'Settle Up Reminder';
    messageText = [
      `*${group.name} - Settle Up*`,
      `Amount: ${formatINR(settlement.amount)}`,
      `From: ${settlement.fromName}`,
      `To: ${settlement.toName}`,
      'Please settle this balance via UPI or Cash.',
      'Shared via FinSync Ji Split Expenses',
    ].join('\n');
  }

  const triggerWhatsApp = (phone?: string) => {
    try {
      const rawDigits = cleanPhone(phone);
      const encText = encodeURIComponent(messageText);
      const webFallback = rawDigits
        ? `https://api.whatsapp.com/send?phone=${rawDigits}&text=${encText}`
        : `https://api.whatsapp.com/send?text=${encText}`;
      const anchor = document.createElement('a');
      anchor.href = webFallback;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      setTimeout(() => {
        if (document.body.contains(anchor)) {
          document.body.removeChild(anchor);
        }
      }, 500);
      showToast('Opening WhatsApp share...', 'success');
    } catch {
      showToast('Failed to open WhatsApp', 'error');
    }
  };

  const triggerSMS = (phone?: string) => {
    openDirectMessageApp(phone, messageText);
  };

  return (
    <div className="fixed inset-0 z-[999] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 pt-[var(--safe-area-top,env(safe-area-inset-top,0px))] sm:p-4 animate-in fade-in duration-150">
      <div className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Share2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                {modalTitle}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Share summary via WhatsApp or Message
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          <pre className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap font-sans leading-relaxed">
            {messageText}
          </pre>

          <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200 truncate">
                Share Summary
              </div>
              <div className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80 truncate">
                Send to WhatsApp or messaging app
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => triggerWhatsApp()}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
              >
                <MessageCircle className="w-4 h-4" />
                <span>WhatsApp</span>
              </button>
              <button
                type="button"
                onClick={() => triggerSMS()}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white font-bold text-xs shadow-md flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
              >
                <MessageSquare className="w-4 h-4" />
                <span>Message</span>
              </button>
            </div>
          </div>
        </div>

        <div className="p-4 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-800 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 text-xs font-bold transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
