import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import { parseExpenseClaimPayload, ExpenseClaimPayload } from '../../utils/groupExpenseEngine';
import { formatINR, formatDate } from '../../utils/formatters';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import {
  X,
  ArrowLeft,
  Check,
  Receipt,
  Users,
  CreditCard,
  Tag,
  Landmark,
  Edit2,
  Calendar,
  Sparkles,
  Smartphone,
  ChevronDown,
  Info,
} from 'lucide-react';
import { useRegisterOverlay } from '../../navigation/NavigationContext';

export const ClaimExpenseModal: React.FC = () => {
  const {
    accounts,
    categories,
    userProfile,
    setIsDebtsModalOpen,
    showToast,
  } = useApp();

  const {
    myGroups,
    groupUser,
    ensureGroupAuth,
    createGroup,
    addMemberToGroup,
    addExpense,
  } = useGroupExpenseContext();

  const { isInstallable, install } = usePWAInstall();

  const [isOpen, setIsOpen] = useState(false);
  const [claimPayload, setClaimPayload] = useState<ExpenseClaimPayload | null>(null);

  // Selected member identity
  const [selectedMemberName, setSelectedMemberName] = useState('');
  const [customShareAmount, setCustomShareAmount] = useState('');

  // Editable fields ("or edit")
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editTotalAmount, setEditTotalAmount] = useState('');
  const [editPaidBy, setEditPaidBy] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editNote, setEditNote] = useState('');

  // Dual-entry settings: Bank Account and Category
  const [categoryId, setCategoryId] = useState('cat_dining');
  const [accountId, setAccountId] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const initializedFromUrlRef = useRef(false);

  // Eligible accounts for paying
  const eligibleAccounts = useMemo(() => {
    return accounts.filter((a) => !a.isArchived && !a.isSystemDebtAccount && a.type !== 'debt');
  }, [accounts]);

  // Inspect URL query once on mount / initial load
  useEffect(() => {
    if (typeof window === 'undefined' || initializedFromUrlRef.current) return;

    try {
      const searchParams = new URLSearchParams(window.location.search);
      const dataParam = searchParams.get('data') || searchParams.get('claim');

      if (dataParam) {
        const parsed = parseExpenseClaimPayload(dataParam);
        if (parsed && parsed.shares && parsed.shares.length > 0) {
          initializedFromUrlRef.current = true;
          setClaimPayload(parsed);
          setEditTitle(parsed.title);
          setEditTotalAmount(parsed.amount.toString());
          setEditPaidBy(parsed.paidBy);
          setEditDate(parsed.date);
          setEditNote(parsed.note || '');

          // Find best matching member name
          const userProfName = (userProfile?.name || '').trim().toLowerCase();
          const match = parsed.shares.find(
            (s) =>
              s.name.trim().toLowerCase() === userProfName ||
              s.name.trim().toLowerCase() === 'you' ||
              s.name.trim().toLowerCase() === 'me'
          );

          if (match) {
            setSelectedMemberName(match.name);
            setCustomShareAmount(match.amount.toString());
          } else {
            // Default to first non-payer or first member
            const nonPayer = parsed.shares.find((s) => s.name.toLowerCase() !== parsed.paidBy.toLowerCase());
            const chosen = nonPayer || parsed.shares[0];
            setSelectedMemberName(chosen.name);
            setCustomShareAmount(chosen.amount.toString());
          }

          setAccountId('');

          setIsOpen(true);
        }
      }
    } catch (e) {
      console.error('Error reading claim parameter', e);
    }
  }, [userProfile, eligibleAccounts]);

  const cleanUrl = () => {
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      const newUrl = window.location.pathname;
      window.history.replaceState({}, document.title, newUrl);
    }
  };

  const handleDismiss = () => {
    setIsOpen(false);
    cleanUrl();
  };

  useRegisterOverlay(isOpen && Boolean(claimPayload), 'claim_expense_modal', 'Claim Expense Receipt', handleDismiss);

  if (!isOpen || !claimPayload) return null;

  // Selected share
  const activeShare = claimPayload.shares.find((s) => s.name === selectedMemberName);
  const shareAmount = parseFloat(customShareAmount) || (activeShare ? activeShare.amount : 0);
  const currentTotalAmount = parseFloat(editTotalAmount) || claimPayload.amount;

  // Is user the payer?
  const isUserPayer =
    selectedMemberName.toLowerCase() === editPaidBy.toLowerCase() ||
    editPaidBy.toLowerCase() === 'you' ||
    editPaidBy.toLowerCase() === (userProfile?.name || '').toLowerCase();

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    if (!selectedMemberName.trim()) {
      showToast('Please select which participant you are', 'error');
      return;
    }

    const finalTitle = editTitle.trim() || claimPayload.title;
    const finalPaidBy = editPaidBy.trim() || claimPayload.paidBy;
    const cleanGroupName = claimPayload.gName.trim() || 'Shared Group';

    // Update shares with custom share amount for the user
    const updatedShares = claimPayload.shares.map((s) => {
      if (s.name === selectedMemberName) {
        return { ...s, amount: shareAmount };
      }
      return s;
    });

    const sharesTotal = Number(updatedShares.reduce((sum, s) => sum + (Number(s.amount) || 0), 0).toFixed(2));
    const finalTotalAmount = sharesTotal > 0 ? sharesTotal : currentTotalAmount;

    setIsSaving(true);
    try {
      const user = groupUser || (await ensureGroupAuth(userProfile?.name));
      const viewerName = userProfile?.name?.trim() || selectedMemberName.trim() || 'You';
      const existingGroup = myGroups.find(
        (g) => !g.isDeleted && g.name.trim().toLowerCase() === cleanGroupName.toLowerCase()
      );

      let targetGroupId = existingGroup?.id;
      if (!targetGroupId) {
        const created = await createGroup(cleanGroupName, 'Imported via WhatsApp link');
        targetGroupId = created?.groupId;
      }
      if (!targetGroupId) {
        showToast('Could not create group for claimed receipt', 'error');
        return;
      }

      const repo = getGlobalGroupRepository();
      await repo.initialize();
      const existingMembers = (await repo.listMembers(targetGroupId, { limit: 200 })).items.filter((m) => !m.deletedAt);
      const selfMember = existingMembers.find(
        (m) => m.accountUid === user.uid || m.id === 'm_user_me' || m.id === `m_${targetGroupId}`
      );
      const selfMemberId = selfMember?.id || `m_${targetGroupId}`;
      const memberIdByName = new Map<string, { memberId: string; displayName: string; uid: string | null }>();

      const isSelfName = (name: string) => {
        const lower = name.trim().toLowerCase();
        return (
          lower === 'you' ||
          lower === 'me' ||
          lower === selectedMemberName.trim().toLowerCase() ||
          Boolean(userProfile?.name && lower === userProfile.name.trim().toLowerCase())
        );
      };

      const ensureMember = async (rawName: string) => {
        const clean = rawName.trim() || 'Member';
        const key = clean.toLowerCase();
        if (memberIdByName.has(key)) return memberIdByName.get(key)!;

        if (isSelfName(clean)) {
          const entry = { memberId: selfMemberId, displayName: viewerName, uid: user.uid || null };
          memberIdByName.set(key, entry);
          return entry;
        }

        const matched = existingMembers.find((m) => m.displayName.trim().toLowerCase() === key);
        if (matched) {
          const entry = { memberId: matched.id, displayName: matched.displayName, uid: matched.accountUid ?? null };
          memberIdByName.set(key, entry);
          return entry;
        }

        const newMemberId = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await addMemberToGroup(targetGroupId, {
          memberId: newMemberId,
          uid: '',
          displayName: clean,
          role: 'member',
          status: 'pending',
          joinedAt: Date.now(),
        });
        const entry = { memberId: newMemberId, displayName: clean, uid: null };
        memberIdByName.set(key, entry);
        return entry;
      };

      const participantEntries: Array<{ memberId: string; displayName: string; uid: string | null; amount: number }> = [];
      for (const s of updatedShares) {
        const member = await ensureMember(s.name);
        const existingIdx = participantEntries.findIndex((p) => p.memberId === member.memberId);
        if (existingIdx >= 0) {
          participantEntries[existingIdx].amount = Number((participantEntries[existingIdx].amount + s.amount).toFixed(2));
        } else {
          participantEntries.push({ ...member, amount: s.amount });
        }
      }
      const payerMember = await ensureMember(finalPaidBy);
      const expenseDate = editDate || claimPayload.date;
      const catName = categories.find((c) => c.id === categoryId)?.name || 'Dining & Food';

      const expenseId = await addExpense({
        groupId: targetGroupId,
        title: finalTitle,
        amountRupees: finalTotalAmount,
        payers: [{ uid: payerMember.memberId, displayName: payerMember.displayName, amountRupees: finalTotalAmount }],
        splitMode: 'exact',
        participants: participantEntries.map((p) => ({
          uid: p.memberId,
          displayName: p.displayName,
          amountRupees: p.amount,
        })),
        date: expenseDate,
        time: claimPayload.time,
        categoryId,
        categoryName: catName,
        description: editNote.trim() || undefined,
        paymentIntent: { accountId: accountId || undefined, includeMyShareInPersonal: true, time: claimPayload.time },
      });

      if (expenseId) {
        showToast(`Imported "${finalTitle}" into "${cleanGroupName}"`, 'success');
        setIsOpen(false);
        cleanUrl();
        setIsDebtsModalOpen(true);
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to save claimed expense receipt', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-70 bg-white dark:bg-slate-900 flex flex-col h-[100dvh] w-full overflow-hidden isolate animate-in slide-in-from-bottom duration-200 keyboard-aware-screen">
      <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col h-full overflow-hidden">
        {/* Fullscreen Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 pt-safe border-b border-slate-100 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shrink-0">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleDismiss}
              className="p-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="w-9 h-9 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Receipt className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">Group Expense Receipt</h2>
              <p className="text-xs text-slate-500 truncate">{claimPayload.gName}</p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleImport}
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1 transition-all cursor-pointer shadow-xs"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Save</span>
            </button>
            <button
              type="button"
              onClick={() => setIsEditing(!isEditing)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 transition-all cursor-pointer ${
                isEditing
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
              title="Edit Receipt Details"
            >
              <Edit2 className="w-3 h-3" />
              <span>{isEditing ? 'Done' : 'Edit'}</span>
            </button>
            <button
              type="button"
              onClick={handleDismiss}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content */}
        <form onSubmit={handleImport} className="flex-1 overflow-y-auto overscroll-contain keyboard-aware-scroll p-4 sm:p-6 space-y-4 pb-safe pb-44">
          {/* Editable Details Mode */}
          {isEditing ? (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Edit2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Edit Receipt Details</span>
                </span>
                <span className="text-[10px] text-slate-400">Modify before saving</span>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  Expense Title
                </label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                    Total Amount (₹)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={editTotalAmount}
                    onChange={(e) => setEditTotalAmount(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                    Paid By
                  </label>
                  <input
                    type="text"
                    value={editPaidBy}
                    onChange={(e) => setEditPaidBy(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                    Date
                  </label>
                  <input
                    type="date"
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                    Your Share Amount (₹)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={customShareAmount}
                    onChange={(e) => setCustomShareAmount(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-emerald-600 dark:text-emerald-400 focus:outline-hidden focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  Note
                </label>
                <input
                  type="text"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="Optional note"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
                />
              </div>
            </div>
          ) : (
            /* Normal Receipt Card */
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    {claimPayload.gName}
                  </span>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                    {editTitle || claimPayload.title}
                  </h3>
                  <p className="text-xs text-slate-500 truncate mt-0.5">
                    Paid by <strong className="text-slate-800 dark:text-slate-200 font-bold">{editPaidBy || claimPayload.paidBy}</strong> · {formatDate(editDate || claimPayload.date)}
                  </p>
                </div>

                <div className="text-right shrink-0">
                  <span className="text-xl font-black text-slate-900 dark:text-white tabular-nums">
                    {formatINR(currentTotalAmount)}
                  </span>
                  <span className="text-[10px] text-slate-400 block">Total bill</span>
                </div>
              </div>

              {(editNote || claimPayload.note) && (
                <p className="text-xs text-slate-600 dark:text-slate-400 pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60 italic">
                  "{editNote || claimPayload.note}"
                </p>
              )}
            </div>
          )}

          {/* Breakdown List */}
          <div className="space-y-1.5">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Bill Breakdown:</span>
            <div className="space-y-1 max-h-32 overflow-y-auto rounded-xl bg-slate-50 dark:bg-slate-800/40 p-2 border border-slate-200/60 dark:border-slate-800">
              {claimPayload.shares.map((s, idx) => (
                <div
                  key={`${s.name}_${idx}`}
                  className="flex items-center justify-between text-xs py-1 px-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800/80"
                >
                  <span className="font-semibold text-slate-800 dark:text-slate-200">{s.name}</span>
                  <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                    {formatINR(s.amount)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Select User's Identity in this Split */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
              Which member are you in this split?
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {claimPayload.shares.map((s, idx) => {
                const isSelected = selectedMemberName === s.name;
                return (
                  <button
                    key={`${s.name}_${idx}`}
                    type="button"
                    onClick={() => {
                      setSelectedMemberName(s.name);
                      setCustomShareAmount(s.amount.toString());
                    }}
                    className={`p-2.5 rounded-xl text-left border transition-all cursor-pointer ${
                      isSelected
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200 font-bold'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <p className="text-xs font-bold truncate">{s.name}</p>
                    <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-extrabold tabular-nums">
                      {formatINR(s.amount)}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Calculated Net Effect Card */}
          <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900/40 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                Your Calculated Share:
              </span>
              <span className="text-base font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                {formatINR(shareAmount)}
              </span>
            </div>
            <p className="text-[11px] text-emerald-700 dark:text-emerald-400 leading-relaxed">
              {isUserPayer
                ? `You paid this expense. ${formatINR(shareAmount)} is your personal share, and ${formatINR(currentTotalAmount - shareAmount)} will be created as receivables in other members' debt ledgers.`
                : `You owe ${formatINR(shareAmount)} to ${editPaidBy || claimPayload.paidBy}. This will be added to ${editPaidBy || claimPayload.paidBy}'s debt ledger as a payable liability and logged in your personal expenses.`}
            </p>
          </div>

          {/* Choose Bank Account & Category */}
          <div className="space-y-3 p-3.5 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200/80 dark:border-slate-800">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Landmark className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Choose Bank Account</span>
                </label>
                <span className="text-[10px] text-slate-400">
                  {isUserPayer ? 'Deducts full bill' : 'Link for payment/repayment'}
                </span>
              </div>
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200 rounded-xl px-3 py-2.5 focus:outline-hidden focus:border-emerald-500 cursor-pointer"
              >
                {eligibleAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} (Balance: {formatINR(a.balance)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Personal Expense Category</span>
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200 rounded-xl px-3 py-2.5 focus:outline-hidden focus:border-emerald-500 cursor-pointer"
              >
                {categories
                  .filter((c) => c.type === 'expense')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {/* PWA Offline Banner */}
          {isInstallable && (
            <div className="p-3 bg-slate-100 dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">
                  Install app to track debts 100% offline
                </span>
              </div>
              <button
                type="button"
                onClick={install}
                className="px-2.5 py-1 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold rounded-lg shrink-0 cursor-pointer"
              >
                Install
              </button>
            </div>
          )}

          {/* Action CTAs - Sticky Safe Bottom Bar */}
          <div className="sticky bottom-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md pt-3.5 pb-8 sm:pb-5 -mx-4 sm:-mx-6 px-4 sm:px-6 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 shrink-0 shadow-lg z-20 modal-bottom-actions">
            <button
              type="button"
              onClick={handleDismiss}
              className="py-3 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 active:scale-[0.99] transition-all cursor-pointer"
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
              <span>Save Receipt Entry</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
