import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useSplitWeb, useRegisterWebOverlay } from '../../context/SplitWebContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { SPLIT_EXPENSE_CATEGORIES } from '../../data/splitCategories';
import type { ExpenseGroup, GroupExpense, GroupSplitType } from '@src/types/index';
import type { ExpenseSplit, GroupSplitMode } from '@src/types/groupExpense';
import { paiseToRupees, rupeesToPaise } from '@src/types/groupExpense';
import { formatINR, toInputDate } from '@src/utils/formatters';
import { evaluateMathExpression } from '@src/utils/safeMathParser';
import { getMemberDisplayName } from '@src/utils/groupExpenseEngine';
import {
  calculateExpenseSplitsPaise,
  createGroupMemberIdResolver,
  normalizeExpensePayers,
  parseGroupRupeesToPaise,
  parseGroupSignedRupeesToPaise,
  validateSplitAmounts,
} from '@src/utils/groupBalanceEngine';
import {
  X,
  Receipt,
  Calculator,
  Calendar,
  Tag,
  Check,
  AlertCircle,
  Activity,
  CircleDot,
  Film,
  Fuel,
  Home,
  ShoppingBag,
  ShoppingCart,
  Utensils,
  Zap,
  Percent,
  Divide,
  Hash,
  ArrowLeft,
  Search,
  Users,
} from 'lucide-react';
import { MaterialDatePickerDialog, formatToM3Date } from '../common/MaterialDatePickerDialog';

const expenseCategoryIcons: Record<string, typeof Tag> = {
  Activity, Film, Fuel, Home, ShoppingBag, ShoppingCart, Tag, Utensils, Zap,
};

function ExpenseCategoryIcon({ name, className }: { name: string; className: string }) {
  const Icon = expenseCategoryIcons[name] ?? CircleDot;
  return <Icon className={className} />;
}

const splitModes: Record<GroupSplitType, GroupSplitMode> = {
  EQUAL: 'equal',
  EXACT: 'exact',
  PERCENT: 'percentage',
  SHARES: 'shares',
  ADJUSTMENT: 'adjustment',
};

interface AddGroupExpenseModalProps {
  isOpen: boolean;
  onClose: () => void;
  group: ExpenseGroup;
  existingExpense?: GroupExpense | null;
}

export const AddGroupExpenseModal: React.FC<AddGroupExpenseModalProps> = ({
  isOpen,
  onClose,
  group,
  existingExpense,
}) => {
  const { showToast } = useSplitWeb();
  const { addExpense, editExpense, activeMembers, groupUser } = useGroupExpenseContext();
  const [hasInitialized, setHasInitialized] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submissionInFlight = useRef(false);

  const [title, setTitle] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [payerMode, setPayerMode] = useState<'single' | 'multiple'>('single');
  const [paidBy, setPaidBy] = useState('user_me');
  const [payerAmounts, setPayerAmounts] = useState<Record<string, string>>({});
  const [date, setDate] = useState(toInputDate(new Date()));
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [time, setTime] = useState(() =>
    new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
  );
  const [note, setNote] = useState('');
  const [categoryId, setCategoryId] = useState('cat_dining');

  const [splitType, setSplitType] = useState<GroupSplitType>('EQUAL');
  const [involvedMembers, setInvolvedMembers] = useState<Record<string, boolean>>({});
  const [adjustments, setAdjustments] = useState<Record<string, string>>({});
  const [exactAmounts, setExactAmounts] = useState<Record<string, string>>({});
  const [percentShares, setPercentShares] = useState<Record<string, string>>({});
  const [unitShares, setUnitShares] = useState<Record<string, string>>({});

  const [isCalcOpen, setIsCalcOpen] = useState(false);
  const [calcExpression, setCalcExpression] = useState('');
  const [isCategoryPickerOpen, setIsCategoryPickerOpen] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');

  useRegisterWebOverlay(isOpen, 'add_group_expense_modal', existingExpense ? 'Edit Group Expense' : 'Add Group Expense', onClose);
  useRegisterWebOverlay(isOpen && isCalcOpen, 'group_expense_calculator', 'Expense Calculator', () => setIsCalcOpen(false));
  useRegisterWebOverlay(isOpen && isCategoryPickerOpen, 'group_expense_category_picker', 'Select Expense Category', () => setIsCategoryPickerOpen(false));

  const modalCategoriesList = useMemo(() => {
    if (!categorySearch.trim()) return SPLIT_EXPENSE_CATEGORIES;
    const q = categorySearch.toLowerCase();
    return SPLIT_EXPENSE_CATEGORIES.filter((c) => c.name.toLowerCase().includes(q));
  }, [categorySearch]);

  const selectedCategory = useMemo(() => {
    return SPLIT_EXPENSE_CATEGORIES.find((c) => c.id === categoryId) || SPLIT_EXPENSE_CATEGORIES[0];
  }, [categoryId]);

  const memberResolver = useMemo(() => createGroupMemberIdResolver(activeMembers), [activeMembers]);
  const currentMemberId = memberResolver(groupUser?.uid ?? 'user_me');
  const hasLegacySelf = activeMembers.some((member) => member.memberId === 'user_me');
  const resolveMemberId = useMemo(
    () => (id: string) => (id === 'user_me' && !hasLegacySelf ? currentMemberId : memberResolver(id)),
    [currentMemberId, hasLegacySelf, memberResolver]
  );

  const uniqueMemberIds = useMemo(() => {
    const eligible = activeMembers.filter((member) => member.status === 'active' || member.status === 'pending');
    const ids =
      activeMembers.length > 0
        ? eligible.map((member) => member.memberId)
        : group.memberIds.map(resolveMemberId);
    if (existingExpense) {
      ids.push(
        resolveMemberId(existingExpense.paidBy),
        ...(existingExpense.payers?.map((payer) => resolveMemberId(payer.uid)) ?? []),
        ...existingExpense.splits.map((split) => resolveMemberId(split.memberId))
      );
    }
    return [...new Set(ids)];
  }, [activeMembers, existingExpense, group.memberIds, resolveMemberId]);

  const departedMembersById = useMemo(() => {
    const map = new Map<string, (typeof activeMembers)[number]>();
    for (const member of activeMembers) {
      if (member.status === 'removed' || member.status === 'left') {
        map.set(member.memberId, member);
      }
    }
    return map;
  }, [activeMembers]);

  const historicalDepartedIds = useMemo(() => {
    if (!existingExpense) return [] as string[];
    const ids = [
      resolveMemberId(existingExpense.paidBy),
      ...(existingExpense.payers ?? []).map(p => resolveMemberId(p.uid)),
      ...existingExpense.splits.map(s => resolveMemberId(s.memberId)),
    ];
    return [...new Set(ids)].filter(id => departedMembersById.has(id));
  }, [existingExpense, departedMembersById, resolveMemberId]);

  const hasHistoricalDeparted = historicalDepartedIds.length > 0;

  const storedSplits = useMemo(
    () => new Map(existingExpense?.splits.map((split) => [resolveMemberId(split.memberId), split])),
    [existingExpense, resolveMemberId]
  );
  const storedAmountPaise = existingExpense ? rupeesToPaise(existingExpense.totalAmount) : null;
  const viewerName = groupUser?.displayName || 'You';
  const activeExistingPayers = useMemo(
    () => (existingExpense?.payers ?? []).filter(payer => payer.amountPaise > 0),
    [existingExpense],
  );
  const hasDepartedPayer = useMemo(() => {
    if (!existingExpense || !hasHistoricalDeparted) return false;
    if (activeExistingPayers.length > 0) {
      return activeExistingPayers.some(p => departedMembersById.has(resolveMemberId(p.uid)));
    }
    return departedMembersById.has(resolveMemberId(existingExpense.paidBy));
  }, [existingExpense, hasHistoricalDeparted, activeExistingPayers, departedMembersById, resolveMemberId]);

  const historicalDepartedPaidPaise = useMemo(() => {
    const map = new Map<string, number>();
    if (!existingExpense) return map;
    if (activeExistingPayers.length > 0) {
      for (const p of activeExistingPayers) {
        const id = resolveMemberId(p.uid);
        if (departedMembersById.has(id)) {
          map.set(id, (map.get(id) ?? 0) + p.amountPaise);
        }
      }
    } else if (storedAmountPaise !== null) {
      const id = resolveMemberId(existingExpense.paidBy);
      if (departedMembersById.has(id)) map.set(id, storedAmountPaise);
    }
    return map;
  }, [existingExpense, activeExistingPayers, storedAmountPaise, departedMembersById, resolveMemberId]);

  const historicalDepartedSplitPaise = useMemo(() => {
    const map = new Map<string, number>();
    for (const id of historicalDepartedIds) {
      const split = storedSplits.get(id);
      map.set(id, split ? rupeesToPaise(split.amount) : 0);
    }
    return map;
  }, [historicalDepartedIds, storedSplits]);



  useEffect(() => {
    if (!isOpen) {
      setHasInitialized(false);
      return;
    }
    if (hasInitialized) return;
    setHasInitialized(true);

    setTitle(existingExpense?.title ?? '');
    setAmountStr(existingExpense?.totalAmount.toString() ?? '');
    const existingPositivePayers = existingExpense?.payers?.filter((payer) => payer.amountPaise > 0) ?? [];
    const isMulti = existingPositivePayers.length > 1;
    setPayerMode(isMulti ? 'multiple' : 'single');
    setPaidBy(existingExpense ? resolveMemberId(existingExpense.paidBy) : currentMemberId);

    const payerMap: Record<string, string> = {};
    for (const uid of uniqueMemberIds) {
      const matched = existingPositivePayers.find((payer) => resolveMemberId(payer.uid) === uid);
      payerMap[uid] = matched ? paiseToRupees(matched.amountPaise).toString() : '';
    }
    setPayerAmounts(payerMap);

    setDate(existingExpense?.date ?? toInputDate(new Date()));
    setTime(
      existingExpense
        ? existingExpense.time ?? ''
        : new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          })
    );
    setNote(existingExpense?.note ?? '');
    setCategoryId(existingExpense?.categoryId || 'cat_dining');
    setSplitType(existingExpense?.splitType ?? 'EQUAL');
    setIsCalcOpen(false);
    setCalcExpression('');

    const invMap: Record<string, boolean> = {};
    const adjustmentMap: Record<string, string> = {};
    const exactMap: Record<string, string> = {};
    const pMap: Record<string, string> = {};
    const sMap: Record<string, string> = {};
    const equalPercentages =
      !existingExpense && uniqueMemberIds.length
        ? calculateExpenseSplitsPaise(10_000, 'equal', uniqueMemberIds.map((uid) => ({ uid })))
        : new Map<string, number>();

    for (const uid of uniqueMemberIds) {
      const split = storedSplits.get(uid);
      invMap[uid] = !existingExpense || Boolean(split);
      adjustmentMap[uid] = split?.adjustment?.toString() ?? '';
      exactMap[uid] = split?.amount.toString() ?? '';
      pMap[uid] = (split?.percentage ?? (equalPercentages.get(uid) ?? 0) / 100).toString();
      sMap[uid] = (split?.shares ?? 1).toString();
    }
    setInvolvedMembers(invMap);
    setExactAmounts(exactMap);
    setAdjustments(adjustmentMap);
    setPercentShares(pMap);
    setUnitShares(sMap);
  }, [isOpen, hasInitialized, existingExpense, uniqueMemberIds, storedSplits, resolveMemberId, currentMemberId]);

  const activeMemberIds = uniqueMemberIds.filter((uid) => involvedMembers[uid]);
  const splitMode = splitModes[splitType];

  const getMemberLabel = (uid: string) =>
    uid === currentMemberId ? viewerName : getMemberDisplayName(uid, [], viewerName, activeMembers);

  const computedSplits = useMemo((): {
    splits: ExpenseSplit[];
    totalPaise: number;
    isValid: boolean;
    usesStoredSplits?: boolean;
    errorMsg?: string;
  } => {
    try {
      const totalPaise = parseGroupRupeesToPaise(amountStr || '0');
      const participants = activeMemberIds.map((uid) => ({
        uid,
        amountPaise: splitMode === 'exact' ? parseGroupRupeesToPaise(exactAmounts[uid] || '0') : undefined,
        percentage: splitMode === 'percentage' ? Number(percentShares[uid] || '0') : undefined,
        shares: splitMode === 'shares' ? Number(unitShares[uid] || '1') : undefined,
        adjustmentPaise: splitMode === 'adjustment' ? parseGroupSignedRupeesToPaise(adjustments[uid] || '0') : undefined,
      }));

      const usesStoredSplits =
        existingExpense?.splitType === splitType &&
        storedAmountPaise === totalPaise &&
        storedSplits.size === participants.length &&
        participants.every(({ uid, amountPaise, percentage, shares, adjustmentPaise }) => {
          const split = storedSplits.get(uid);
          return (
            split &&
            (amountPaise === undefined || amountPaise === rupeesToPaise(split.amount)) &&
            (percentage === undefined || percentage === (split.percentage ?? 0)) &&
            (shares === undefined || shares === (split.shares ?? 1)) &&
            (adjustmentPaise === undefined || adjustmentPaise === rupeesToPaise(split.adjustment ?? 0))
          );
        }) &&
        validateSplitAmounts(
          totalPaise,
          [...storedSplits.values()].map((split) => ({
            amountPaise: rupeesToPaise(split.amount),
          }))
        ).valid;

      const allocation = usesStoredSplits
        ? new Map([...storedSplits].map(([uid, split]) => [uid, rupeesToPaise(split.amount)]))
        : calculateExpenseSplitsPaise(totalPaise, splitMode, participants);
      const splits = participants.map(({ uid, percentage, shares, adjustmentPaise }) => ({
        uid,
        displayName: getMemberLabel(uid),
        amountPaise: allocation.get(uid)!,
        percentage,
        shares,
        adjustmentPaise,
      }));
      for (const depId of historicalDepartedIds) {
        const expectedSplit = historicalDepartedSplitPaise.get(depId) ?? 0;
        const nextSplit = splits.find(s => s.uid === depId)?.amountPaise ?? 0;
        if (expectedSplit !== nextSplit) {
          const depName = departedMembersById.get(depId)?.displayName || 'Departed member';
          return {
            splits,
            totalPaise,
            isValid: false,
            usesStoredSplits,
            errorMsg: `${depName} left or was removed, so their split share (${formatINR(paiseToRupees(expectedSplit))}) cannot be changed.`,
          };
        }
      }
      return { splits, totalPaise, isValid: true, usesStoredSplits };
    } catch (error) {
      return { splits: [], totalPaise: 0, isValid: false, errorMsg: (error as Error).message };
    }
  }, [
    amountStr,
    activeMemberIds,
    exactAmounts,
    percentShares,
    unitShares,
    adjustments,
    splitType,
    splitMode,
    existingExpense,
    storedAmountPaise,
    storedSplits,
    viewerName,
    activeMembers,
    currentMemberId,
    historicalDepartedIds,
    historicalDepartedSplitPaise,
    departedMembersById,
  ]);

  const computedPayers = useMemo((): {
    isValid: boolean;
    payers: Array<{ uid: string; displayName: string; amountPaise: number; amountRupees: string }>;
    enteredPaise: number;
    remainingPaise: number;
    errorMsg?: string;
  } => {
    const totalPaise = computedSplits.totalPaise;
    const findChangedDepartedPayer = (rows: { uid: string; amountPaise: number }[]) =>
      historicalDepartedIds.find(id => (historicalDepartedPaidPaise.get(id) ?? 0) !==
        (rows.find(row => row.uid === id)?.amountPaise ?? 0));
    const payerError = (id: string) =>
      (departedMembersById.get(id)?.displayName || 'Departed member') + ' has a locked historical payer contribution.';
    if (payerMode === 'single') {
      if (!uniqueMemberIds.includes(paidBy)) {
        return {
          isValid: false,
          payers: [],
          enteredPaise: 0,
          remainingPaise: totalPaise,
          errorMsg: 'Select a payer from this group.',
        };
      }
      const changedPayer = findChangedDepartedPayer([{ uid: paidBy, amountPaise: totalPaise }]);
      return {
        isValid: totalPaise > 0 && !changedPayer,
        errorMsg: changedPayer ? payerError(changedPayer) : undefined,
        payers: [
          {
            uid: paidBy,
            displayName: getMemberLabel(paidBy),
            amountPaise: totalPaise,
            amountRupees: amountStr || '0',
          },
        ],
        enteredPaise: totalPaise,
        remainingPaise: 0,
      };
    }

    try {
      let enteredPaise = 0;
      const candidateRows = uniqueMemberIds.map((uid) => {
        const raw = (payerAmounts[uid] || '').trim();
        const paise = raw ? parseGroupRupeesToPaise(raw) : 0;
        enteredPaise += paise;
        return {
          uid,
          displayName: getMemberLabel(uid),
          amountPaise: paise,
          amountRupees: raw || '0',
        };
      });

      if (totalPaise <= 0) {
        return {
          isValid: false,
          payers: [],
          enteredPaise,
          remainingPaise: 0,
          errorMsg: 'Enter an expense total greater than zero.',
        };
      }

      const normalized = normalizeExpensePayers(totalPaise, candidateRows);
      const changedPayer = findChangedDepartedPayer(normalized);
      return {
        isValid: !changedPayer,
        errorMsg: changedPayer ? payerError(changedPayer) : undefined,
        payers: normalized,
        enteredPaise,
        remainingPaise: 0,
      };
    } catch (error) {
      let enteredPaise = 0;
      for (const uid of uniqueMemberIds) {
        const raw = (payerAmounts[uid] || '').trim();
        try {
          if (raw) enteredPaise += parseGroupRupeesToPaise(raw);
        } catch {
          // Ignore malformed field while counting entered total
        }
      }
      return {
        isValid: false,
        payers: [],
        enteredPaise,
        remainingPaise: totalPaise - enteredPaise,
        errorMsg: (error as Error).message,
      };
    }
  }, [payerMode, paidBy, payerAmounts, uniqueMemberIds, computedSplits.totalPaise, amountStr, viewerName, activeMembers, currentMemberId,
    historicalDepartedIds, historicalDepartedPaidPaise, departedMembersById]);

  const handleEvaluateCalc = () => {
    try {
      const result = evaluateMathExpression(calcExpression);
      if (typeof result === 'number' && Number.isFinite(result) && result >= 0) {
        const rounded = Math.round(result * 100) / 100;
        setAmountStr(rounded.toString());
        setIsCalcOpen(false);
        setCalcExpression('');
        showToast(`Calculated: ${formatINR(rounded)}`, 'info');
      } else {
        showToast('Result must be a valid non-negative number', 'error');
      }
    } catch {
      showToast('Invalid math expression', 'error');
    }
  };

  const toggleMemberInvolvement = (mId: string) => {
    setInvolvedMembers((prev) => ({
      ...prev,
      [mId]: !prev[mId],
    }));
  };

  const handleAutoFillRemainder = (targetMemberId: string) => {
    try {
      const amountPaise = parseGroupRupeesToPaise(amountStr || '0');
      const otherTotalPaise = activeMemberIds
        .filter((uid) => uid !== targetMemberId)
        .reduce((sum, uid) => sum + parseGroupRupeesToPaise(exactAmounts[uid] || '0'), 0);
      const remainder = paiseToRupees(Math.max(0, amountPaise - otherTotalPaise));
      setExactAmounts((prev) => ({ ...prev, [targetMemberId]: remainder.toString() }));
    } catch (error) {
      showToast((error as Error).message, 'error');
    }
  };

  const handleFillPayerRemainder = (targetMemberId: string) => {
    try {
      const amountPaise = parseGroupRupeesToPaise(amountStr || '0');
      const otherTotalPaise = uniqueMemberIds
        .filter((uid) => uid !== targetMemberId)
        .reduce((sum, uid) => {
          const raw = (payerAmounts[uid] || '').trim();
          return sum + (raw ? parseGroupRupeesToPaise(raw) : 0);
        }, 0);
      const remainder = paiseToRupees(Math.max(0, amountPaise - otherTotalPaise));
      setPayerAmounts((prev) => ({ ...prev, [targetMemberId]: remainder.toString() }));
    } catch (error) {
      showToast((error as Error).message, 'error');
    }
  };

  const totalLocked = payerMode === 'single' && departedMembersById.has(paidBy);
  const switchPayerMode = (nextMode: 'single' | 'multiple') => {
    if (hasDepartedPayer || nextMode === payerMode) return;
    if (nextMode === 'multiple') {
      const hasAnyEntered = uniqueMemberIds.some((uid) => Number(payerAmounts[uid] || 0) > 0);
      if (!hasAnyEntered && amountStr && Number(amountStr) > 0) {
        setPayerAmounts((prev) => ({ ...prev, [paidBy]: amountStr }));
      }
    } else {
      const positive = uniqueMemberIds.find((uid) => Number(payerAmounts[uid] || 0) > 0);
      if (positive) setPaidBy(positive);
    }
    setPayerMode(nextMode);
  };

  const canSubmit = computedSplits.isValid && computedPayers.isValid && !isSubmitting;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submissionInFlight.current) return;
    if (!title.trim()) {
      showToast('Please enter an expense title', 'error');
      return;
    }
    if (!computedSplits.isValid || computedSplits.splits.length === 0) {
      showToast(computedSplits.errorMsg || 'Please fix the split allocation', 'error');
      return;
    }
    if (!computedPayers.isValid || computedPayers.payers.length === 0) {
      showToast(computedPayers.errorMsg || 'Please fix the payer amounts', 'error');
      return;
    }

    submissionInFlight.current = true;
    setIsSubmitting(true);
    const fields = {
      title: title.trim(),
      date,
      time,
      categoryId,
      categoryName: selectedCategory?.name || 'General',
      description: note.trim() || undefined,
    };

    try {
      if (existingExpense) {
        const amountChanged = computedSplits.totalPaise !== storedAmountPaise;
        await editExpense(group.id, existingExpense.id, {
          ...fields,
          amountPaise: amountChanged ? computedSplits.totalPaise : undefined,
          payers: computedPayers.payers.map(({ uid, displayName, amountPaise }) => ({
            uid,
            displayName,
            amountPaise,
          })),
          splits: computedSplits.usesStoredSplits ? undefined : computedSplits.splits,
          splitMode: existingExpense.splitType !== splitType ? splitMode : undefined,
        });

        showToast('Expense updated', 'success');
      } else {
        await addExpense({
          ...fields,
          groupId: group.id,
          amountRupees: amountStr,
          payers: computedPayers.payers.map(({ uid, displayName, amountRupees }) => ({
            uid,
            displayName,
            amountRupees,
          })),
          splitMode,
          participants: computedSplits.splits.map(({ uid, displayName, percentage, shares }) => ({
            uid,
            displayName,
            amountRupees: splitMode === 'exact' ? exactAmounts[uid] || '0' : undefined,
            adjustmentRupees: splitMode === 'adjustment' ? adjustments[uid] || '0' : undefined,
            percentage,
            shares,
          })),
        });

        showToast('Expense added', 'success');
      }
      onClose();
    } catch (err: any) {
      showToast(`Failed to save expense: ${err?.message || 'Error'}`, 'error');
    } finally {
      submissionInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col w-full h-full overflow-hidden animate-in fade-in duration-200">
      <header className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 pt-safe border-b border-slate-200/80 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shrink-0 shadow-2xs">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Receipt className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
              {existingExpense ? 'Edit Group Expense' : 'Add Group Expense'}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[200px] sm:max-w-xs">{group.name}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition-colors ${
              canSubmit
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
            }`}
          >
            <Check className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>{existingExpense ? 'Save' : 'Add'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            title="Close Expense"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 pb-safe pb-20">
        <form onSubmit={handleSubmit} className="max-w-2xl mx-auto space-y-5">
          {/* Title & Total Amount */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">
                Description / Title
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Beach Shack Dinner, Cab Fare, Villa Booking"
                  className="w-full pl-9 pr-3 py-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:border-emerald-500"
                />
                <Receipt className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">Total Amount (₹)</label>
                <button
                  type="button"
                  onClick={() => setIsCalcOpen(!isCalcOpen)}
                  disabled={totalLocked}
                  className={`text-[11px] font-semibold flex items-center gap-1 px-2 py-0.5 rounded-lg transition-colors cursor-pointer ${
                    isCalcOpen
                      ? 'bg-emerald-600 text-white'
                      : 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                  }`}
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>Mini Calc</span>
                </button>
              </div>

              <div className="relative">
                <div className="absolute left-3.5 top-2.5 text-lg font-bold text-emerald-600 dark:text-emerald-400">₹</div>
                <input
                  type="number"
                  step="0.01"
                  required
                  min="0.01"
                  value={amountStr}
                  disabled={totalLocked}
                  onChange={(e) => setAmountStr(e.target.value)}
                  placeholder="0.00"
                  className="w-full pl-9 pr-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xl font-black text-slate-900 dark:text-white tabular-nums placeholder:text-slate-400 focus:outline-hidden focus:border-emerald-500"
                />
              </div>

              {isCalcOpen && (
                <div className="mt-2 p-3 bg-slate-100 dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2 animate-in fade-in duration-100">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={calcExpression}
                      onChange={(e) => setCalcExpression(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleEvaluateCalc();
                        }
                      }}
                      placeholder="e.g. 450 + 120 * 2"
                      className="flex-1 px-3 py-1.5 bg-white dark:bg-slate-900 rounded-xl text-xs font-mono font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 focus:outline-hidden"
                    />
                    <button
                      type="button"
                      onClick={handleEvaluateCalc}
                      className="px-3 py-1.5 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-500 cursor-pointer"
                    >
                      Apply =
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {['+100', '+500', '+1000', '+2000'].map((btn) => (
                      <button
                        key={btn}
                        type="button"
                        onClick={() => {
                          const curr = parseFloat(amountStr) || 0;
                          const addVal = parseFloat(btn.replace('+', ''));
                          setAmountStr((curr + addVal).toString());
                        }}
                        className="px-2 py-1 bg-white dark:bg-slate-900 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-bold rounded-lg text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 cursor-pointer"
                      >
                        {btn}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setCalcExpression('')}
                      className="ml-auto px-2 py-1 text-[11px] font-semibold text-rose-500 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {hasHistoricalDeparted && (
            <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">
              Former members’ payer contributions and split shares are locked. An edit must also keep their group balances at ₹0.00.
            </p>
          )}

          {/* Single vs Multiple Payers */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">Paid By</label>
              <div className="inline-flex p-0.5 rounded-xl bg-slate-200/70 dark:bg-slate-800 text-[11px] font-semibold">
                <button
                  type="button"
                  disabled={hasDepartedPayer}
                  onClick={() => switchPayerMode('single')}
                  className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                    payerMode === 'single'
                      ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs font-bold'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Single Payer
                </button>
                <button
                  type="button"
                  disabled={hasDepartedPayer}
                  onClick={() => switchPayerMode('multiple')}
                  className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer flex items-center gap-1 ${
                    payerMode === 'multiple'
                      ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs font-bold'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Users className="w-3 h-3" />
                  <span>Multiple Payers</span>
                </button>
              </div>
            </div>

            {payerMode === 'single' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {uniqueMemberIds.map((mId) => {
                  const name = getMemberLabel(mId);
                  const isSelected = paidBy === mId;
                  return (
                    <button
                      key={mId}
                      type="button"
                      disabled={departedMembersById.has(mId) || hasDepartedPayer}
                      onClick={() => setPaidBy(mId)}
                      className={`p-2.5 rounded-xl border text-left flex items-center gap-2 transition-all cursor-pointer ${
                        isSelected
                          ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 font-bold'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                      }`}
                    >
                      <div
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                          isSelected
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {mId === currentMemberId ? 'You' : name[0]?.toUpperCase() || 'M'}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold truncate">
                          {mId === currentMemberId ? `You (${viewerName})` : name}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 bg-white dark:bg-slate-900">
                <div className="flex items-center justify-between text-[11px] pb-1.5 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400 font-medium">
                    Enter how much each member paid
                  </span>
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      computedPayers.isValid
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {formatINR(paiseToRupees(computedPayers.enteredPaise))} / {formatINR(paiseToRupees(computedSplits.totalPaise))}
                  </span>
                </div>

                {uniqueMemberIds.map((mId) => {
                  const name = getMemberLabel(mId);
                  return (
                    <div key={mId} className="flex items-center justify-between gap-3 py-1">
                      <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                        {name} {mId === currentMemberId ? '(You)' : ''}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="relative">
                          <span className="absolute left-2.5 top-1.5 text-xs text-slate-400">₹</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder="0.00"
                            disabled={departedMembersById.has(mId)}
                            value={payerAmounts[mId] || ''}
                            onChange={(e) => setPayerAmounts((prev) => ({ ...prev, [mId]: e.target.value }))}
                            className="w-28 pl-6 pr-2 py-1 bg-slate-50 dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-right tabular-nums focus:outline-hidden focus:border-emerald-500"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={departedMembersById.has(mId)}
                          onClick={() => handleFillPayerRemainder(mId)}
                          className="px-2 py-1 text-[10px] bg-slate-100 dark:bg-slate-800 hover:bg-emerald-600 hover:text-white rounded-lg text-slate-700 dark:text-slate-300 font-bold border border-slate-200 dark:border-slate-700 cursor-pointer transition-colors"
                          title="Fill remaining amount"
                        >
                          Fill
                        </button>
                      </div>
                    </div>
                  );
                })}

                {!computedPayers.isValid && computedPayers.errorMsg && (
                  <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400 pt-1">
                    {computedPayers.errorMsg}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Category Picker Row */}
          <div className="p-3.5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 shrink-0">
              <Tag className="w-3.5 h-3.5 text-slate-400" />
              Expense Category
            </span>
            <button
              type="button"
              onClick={() => {
                setCategorySearch('');
                setIsCategoryPickerOpen(true);
              }}
              className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 transition-all cursor-pointer max-w-[220px]"
            >
              <div
                className="w-4 h-4 rounded-md flex items-center justify-center text-white shrink-0 text-[10px]"
                style={{ backgroundColor: selectedCategory.color }}
              >
                <ExpenseCategoryIcon name={selectedCategory.icon} className="w-2.5 h-2.5" />
              </div>
              <span className="truncate flex-1 text-left">{selectedCategory.name}</span>
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">Change</span>
            </button>
          </div>

          {/* Split Method */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-400">Split Method</label>
              <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                {activeMemberIds.length} member{activeMemberIds.length !== 1 ? 's' : ''} involved
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 sm:grid-cols-5 bg-slate-200/70 dark:bg-slate-800/80 rounded-2xl text-xs font-semibold">
              <button
                type="button"
                onClick={() => setSplitType('EQUAL')}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer ${
                  splitType === 'EQUAL'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-bold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                }`}
              >
                <Divide className="w-3.5 h-3.5" />
                <span>Equal</span>
              </button>

              <button
                type="button"
                onClick={() => setSplitType('EXACT')}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer ${
                  splitType === 'EXACT'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-bold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                }`}
              >
                <span>₹ Exact</span>
              </button>

              <button
                type="button"
                onClick={() => setSplitType('PERCENT')}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer ${
                  splitType === 'PERCENT'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-bold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                }`}
              >
                <Percent className="w-3.5 h-3.5" />
                <span>%</span>
              </button>

              <button
                type="button"
                onClick={() => setSplitType('SHARES')}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer ${
                  splitType === 'SHARES'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-bold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                }`}
              >
                <Hash className="w-3.5 h-3.5" />
                <span>Shares</span>
              </button>
              <button
                type="button"
                onClick={() => setSplitType('ADJUSTMENT')}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer ${
                  splitType === 'ADJUSTMENT'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-bold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                }`}
              >
                <Hash className="w-3.5 h-3.5" />
                <span>Adjustments</span>
              </button>
            </div>
          </div>

          {/* Member Split Inputs */}
          <div className="space-y-2 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 bg-white dark:bg-slate-900/50">
            {uniqueMemberIds.map((mId) => {
              const name = getMemberLabel(mId);
              const isDeparted = departedMembersById.has(mId);
              const isInvolved = !!involvedMembers[mId];
              const computedSplit = computedSplits.splits.find((split) => split.uid === mId);

              return (
                <div
                  key={mId}
                  className={`flex items-center justify-between gap-3 p-2 rounded-xl transition-colors ${
                    isInvolved
                      ? 'bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80'
                      : 'opacity-50 hover:opacity-80'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      disabled={isDeparted} checked={isInvolved}
                      onChange={() => toggleMemberInvolvement(mId)}
                      className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4 cursor-pointer"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {name} {mId === currentMemberId ? '(You)' : ''}
                      </p>
                      {isInvolved && computedSplit && (
                        <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-bold tabular-nums">
                          Share: {formatINR(paiseToRupees(computedSplit.amountPaise))}
                        </p>
                      )}
                    </div>
                  </div>

                  {isInvolved && (
                    <div className="flex items-center gap-2 shrink-0">
                      {splitType === 'EXACT' && (
                        <div className="flex items-center gap-1">
                          <div className="relative">
                            <span className="absolute left-2 top-1.5 text-xs text-slate-400">₹</span>
                            <input
                              type="number"
                              step="0.01"
                              placeholder="0.00"
                              disabled={isDeparted} value={exactAmounts[mId] || ''}
                              onChange={(e) => setExactAmounts({ ...exactAmounts, [mId]: e.target.value })}
                              className="w-24 pl-5 pr-2 py-1 bg-white dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-right tabular-nums focus:outline-hidden focus:border-emerald-500"
                            />
                          </div>
                          <button
                            type="button"
                            title="Fill remaining balance to this member"
                            disabled={isDeparted} onClick={() => handleAutoFillRemainder(mId)}
                            className="p-1 text-[10px] bg-slate-200 dark:bg-slate-700 hover:bg-emerald-600 hover:text-white rounded text-slate-700 dark:text-slate-300 font-bold cursor-pointer"
                          >
                            Fill
                          </button>
                        </div>
                      )}

                      {splitType === 'PERCENT' && (
                        <div className="relative">
                          <input
                            type="number"
                            step="0.01"
                            placeholder="0"
                            disabled={isDeparted} value={percentShares[mId] || ''}
                            onChange={(e) => setPercentShares({ ...percentShares, [mId]: e.target.value })}
                            className="w-20 pl-2 pr-5 py-1 bg-white dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-right tabular-nums focus:outline-hidden focus:border-emerald-500"
                          />
                          <span className="absolute right-2 top-1.5 text-xs text-slate-400">%</span>
                        </div>
                      )}

                      {splitType === 'ADJUSTMENT' && (
                        <input aria-label="Adjustment in rupees" disabled={isDeparted} inputMode="decimal" value={adjustments[mId] ?? ""}
                          onChange={event => setAdjustments({ ...adjustments, [mId]: event.target.value })}
                          className="w-24 rounded-lg border border-slate-200 bg-transparent px-2 py-1 text-right dark:border-slate-700" placeholder="₹ 0" />
                      )}
                      {splitType === 'SHARES' && (
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            step="1"
                            min="1"
                            disabled={isDeparted} value={unitShares[mId] || '1'}
                            onChange={(e) => setUnitShares({ ...unitShares, [mId]: e.target.value })}
                            className="w-16 px-2 py-1 bg-white dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-center tabular-nums focus:outline-hidden focus:border-emerald-500"
                          />
                          <span className="text-xs text-slate-500">
                            share{parseFloat(unitShares[mId] || '1') !== 1 ? 's' : ''}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {!computedSplits.isValid && computedSplits.errorMsg && (
            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-300">
              <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
              <span>{computedSplits.errorMsg}</span>
            </div>
          )}

          {/* Date & Note */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Date</label>
              <button
                type="button"
                onClick={() => setIsDatePickerOpen(true)}
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white flex items-center justify-between hover:border-emerald-500 cursor-pointer"
              >
                <span className="tabular-nums">
                  {date ? formatToM3Date(new Date(date)) : 'Select Date'}
                </span>
                <Calendar className="w-3.5 h-3.5 text-emerald-500 shrink-0 ml-1" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Optional Note</label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Notes or bill reference"
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="sticky bottom-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md pt-3 pb-safe pb-3 px-4 sm:px-6 -mx-4 sm:-mx-6 border-t border-slate-200/80 dark:border-slate-800 shrink-0 shadow-lg z-20">
            <button
              type="submit"
              disabled={!canSubmit}
              className={`w-full py-3.5 rounded-2xl font-black text-sm flex items-center justify-center gap-2 shadow-lg transition-all ${
                canSubmit
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-500/25 active:scale-[0.99] cursor-pointer'
                  : 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
              }`}
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
              <span>{existingExpense ? 'Save Changes' : 'Save Expense'}</span>
            </button>
          </div>
        </form>
      </main>

      {isCategoryPickerOpen && (
        <div className="fixed inset-0 z-70 bg-white dark:bg-slate-900 flex flex-col h-full w-full overflow-hidden animate-in fade-in duration-150">
          <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 pt-[calc(0.875rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] border-b border-slate-100 dark:border-slate-800 shrink-0">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsCategoryPickerOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                title="Back to Entry"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div>
                <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <span>Select Expense Category</span>
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                    ({SPLIT_EXPENSE_CATEGORIES.length})
                  </span>
                </h3>
                <p className="text-xs text-slate-400">Tap any category to select and return</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsCategoryPickerOpen(false)}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="px-4 sm:px-6 py-2.5 border-b border-slate-100 dark:border-slate-800 shrink-0 bg-slate-50/50 dark:bg-slate-800/30">
            <div className="relative max-w-xl mx-auto">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                autoFocus
                placeholder="Search category name..."
                value={categorySearch}
                onChange={(e) => setCategorySearch(e.target.value)}
                className="w-full pl-9 pr-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="p-3 sm:p-5 pb-[calc(1rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] overflow-y-auto flex-1">
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5 max-w-3xl mx-auto">
              {modalCategoriesList.map((cat) => {
                const isSelected = cat.id === categoryId;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setCategoryId(cat.id);
                      setIsCategoryPickerOpen(false);
                    }}
                    className={`p-3 rounded-2xl border flex flex-col items-center justify-center text-center transition-all cursor-pointer min-h-[82px] relative active:scale-95 ${
                      isSelected
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100 ring-2 ring-emerald-500/30 shadow-xs'
                        : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    {isSelected && (
                      <div className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-emerald-500 text-white flex items-center justify-center">
                        <Check className="w-2.5 h-2.5 stroke-[3]" />
                      </div>
                    )}
                    <div
                      className="w-8 h-8 rounded-xl flex items-center justify-center text-white mb-1.5 shadow-xs shrink-0"
                      style={{ backgroundColor: cat.color }}
                    >
                      <ExpenseCategoryIcon name={cat.icon} className="w-4 h-4" />
                    </div>
                    <span className="text-[11px] font-bold truncate w-full leading-tight block">{cat.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <MaterialDatePickerDialog
        isOpen={isDatePickerOpen}
        onClose={() => setIsDatePickerOpen(false)}
        initialDate={date || new Date()}
        onSelect={(selectedDateObj) => {
          setDate(toInputDate(selectedDateObj));
          setIsDatePickerOpen(false);
        }}
      />
    </div>
  );
};
