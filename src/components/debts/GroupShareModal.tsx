import React, { useState } from 'react';
import { ExpenseGroup, GroupExpense } from '../../types';
import type { GroupMember } from '../../types/groupExpense';
import { useApp } from '../../context/AppContext';
import { formatINR } from '../../utils/formatters';
import { openDirectMessageApp } from '../../utils/smsHelper';
import { openWhatsAppShare } from '../../utils/phoneUtils';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import {
  getMemberDisplayName,
  getLocalGroupMemberDisplayName,
  SimplifiedDebtTransfer,
} from '../../utils/groupExpenseEngine';
import {
  X,
  Share2,
  MessageCircle,
  MessageSquare,
  Phone,
  Edit2,
  Users,
  Sparkles,
} from 'lucide-react';

interface GroupShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  group: ExpenseGroup;
  expense?: GroupExpense | null;
  settlement?: SimplifiedDebtTransfer | null;
  members: GroupMember[];
}

export const GroupShareModal: React.FC<GroupShareModalProps> = ({
  isOpen,
  onClose,
  group,
  expense,
  settlement,
  members,
}) => {
  const { debts, updateDebt, userProfile, showToast } = useApp();

  const [copied, setCopied] = useState(false);
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editingPhoneValue, setEditingPhoneValue] = useState('');

  useRegisterOverlay(
    isOpen && Boolean(group) && Boolean(expense || settlement),
    'group_share_modal',
    'Share Group Details',
    onClose
  );

  if (!isOpen || !group || (!expense && !settlement)) return null;

  const userProfileName = userProfile?.name || 'You';



  let messageText = '';
  let modalTitle = 'Share Group Details';

  if (expense) {
    modalTitle = `Share Expense: ${expense.title}`;
    const nameFor = (id: string) => {
      const member = members.find(row => row.memberId === id || row.uid === id);
      return member ? getLocalGroupMemberDisplayName(group.id, member, debts) : getMemberDisplayName(id, debts, userProfileName);
    };
    const payerName = nameFor(expense.paidBy);
    messageText = [
      `✈️ *${group.name}*`,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `📌 *Expense:* ${expense.title}`,
      `💰 *Total Amount:* ${formatINR(expense.totalAmount)}`,
      `💳 *Paid by:* ${payerName}`,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `*Split Breakdown:*`,
      ...expense.splits.map((s) => {
        const name = nameFor(s.memberId);
        return `▫️ ${name}: ${formatINR(s.amount)}`;
      }),
      expense.note ? `\n📝 *Note:* ${expense.note}` : '',
      `━━━━━━━━━━━━━━━━━━━━━`,
      `⚡ Managed via FinSync · Log Split Track Analyse Grow`,
    ]
      .filter(Boolean)
      .join('\n');
  } else if (settlement) {
    modalTitle = `Settle Up Reminder`;
    messageText = [
      `🤝 *${group.name} - Settle Up*`,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `💰 *Amount:* ${formatINR(settlement.amount)}`,
      `👤 *From:* ${settlement.fromName}`,
      `🎯 *To:* ${settlement.toName}`,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `🔴 Please settle this pending balance via UPI or Cash.`,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `⚡ Recorded via FinSync · Log Split Track Analyse Grow`,
    ].join('\n');
  }

  const triggerWhatsApp = (phone?: string) => {
    void openWhatsAppShare(messageText, phone).then((res) => {
      if (res.launched) {
        showToast('Opening WhatsApp share...', 'success');
      } else {
        showToast('Failed to open WhatsApp', 'error');
      }
    });
  };

  const triggerSMS = (phone?: string) => {
    openDirectMessageApp(phone, messageText);
  };

  const handleSavePhone = (memberId: string) => {
    if (memberId === 'user_me') {
      setEditingMemberId(null);
      return;
    }
    updateDebt(memberId, { phone: editingPhoneValue.trim() });
    showToast('Phone updated successfully', 'success');
    setEditingMemberId(null);
  };

  const relevantMemberIds = expense
    ? expense.splits.map((s) => s.memberId)
    : settlement
    ? [settlement.fromId, settlement.toId]
    : group.memberIds;

  return (
    <div className="fixed inset-0 z-[999] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 pt-[var(--safe-area-top,env(safe-area-inset-top,0px))] sm:p-4 animate-in fade-in duration-150">
      <div className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Share2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                {modalTitle}
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                Share via WhatsApp or SMS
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

        {/* Scrollable Body */}
        <div className="p-5 space-y-5 overflow-y-auto flex-1">
          {/* WhatsApp / SMS Broadcast Intent */}
          <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200 truncate">
                Share via WhatsApp or SMS
              </div>
              <div className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80 truncate">
                Direct native app intents
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => triggerWhatsApp()}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md shadow-emerald-600/20 flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
              >
                <MessageCircle className="w-4 h-4 fill-white" />
                <span>WhatsApp</span>
              </button>
              <button
                type="button"
                onClick={() => triggerSMS()}
                className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md shadow-blue-600/20 flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
              >
                <MessageSquare className="w-4 h-4 fill-white" />
                <span>Message</span>
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] sm:p-4 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-800 flex justify-end">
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
