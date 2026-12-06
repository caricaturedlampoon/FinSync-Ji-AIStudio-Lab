import React, { useState, useMemo, useEffect, useRef, useId } from 'react';
import { useApp } from '../../context/AppContext';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import type { ExpenseGroup, GroupExpense, GroupSplitType, Debt, Account } from '../../types';
import type { ExpenseSplit, GroupSplitMode } from '../../types/groupExpense';
import { paiseToRupees, rupeesToPaise } from '../../types/groupExpense';
import { formatINR, toInputDate } from '../../utils/formatters';
import { evaluateMathExpression } from '../../utils/safeMathParser';
import { getMemberDisplayName } from '../../utils/groupExpenseEngine';
import {
  calculateExpenseSplitsPaise,
  createGroupMemberIdResolver,
  parseGroupRupeesToPaise,
  parseGroupSignedRupeesToPaise,
  validateSplitAmounts,
} from '../../utils/groupBalanceEngine';
import {
  X,
  Plus,
  Receipt,
  Calculator,
  Calendar,
  Clock,
  User,
  CreditCard,
  Tag,
  Check,
  AlertCircle,
  Percent,
  Divide,
  Hash,
  DollarSign,
  ArrowRight,
  ArrowLeft,
  Search,
  Layers,
} from 'lucide-react';
import { AccountAvatar } from '../common/AccountAvatar';
import { AccountSelectFullScreenModal } from '../common/AccountSelectFullScreenModal';
import { IconRenderer } from '../common/IconRenderer';
import { MaterialDatePickerDialog, formatToM3Date } from '../common/MaterialDatePickerDialog';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { keyboardManager } from '../../services/keyboardManager';

const splitModes: Record<GroupSplitType, GroupSplitMode> = {
  EQUAL: 'equal',
  EXACT: 'exact',
  PERCENT: 'percentage',
  SHARES: 'shares',
  ADJUSTMENT: 'adjustment',
};

function toHtmlTimeInput(formattedTime: string): string {
  const trimmed = formattedTime.trim();
  const match24 = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (match24) return `${match24[1].padStart(2, '0')}:${match24[2]}`;
  const match12 = /^(0?\d|1[0-2]):([0-5]\d)\s*(AM|PM)$/i.exec(trimmed);
  if (!match12) return '';
  let hours = Number(match12[1]);
  const minutes = match12[2];
  const meridiem = match12[3].toUpperCase();
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  return `${String(hours).padStart(2, '0')}:${minutes}`;
}

function fromHtmlTimeInput(htmlTime: string): string {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(htmlTime.trim());
  if (!match) return '';
  let hours = Number(match[1]);
  const minutes = match[2];
  const meridiem = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${meridiem}`;
}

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
  const formId = useId();
  const {
    debts,
    accounts,
    categories,
    userProfile,
    showToast,
  } = useApp();

  const { addExpense, editExpense, activeMembers, groupUser } = useGroupExpenseContext();
  const [hasInitialized, setHasInitialized] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submissionInFlight = useRef(false);

  // Basic Form States
  const [title, setTitle] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [paidBy, setPaidBy] = useState('user_me');
  const [date, setDate] = useState(toInputDate(new Date()));
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [time, setTime] = useState(() => {
    return new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  });
  const [note, setNote] = useState('');
  const [categoryId, setCategoryId] = useState('cat_dining');
  const [accountId, setAccountId] = useState('');
  const [includeMyShareInPersonal, setIncludeMyShareInPersonal] = useState(true);

  // Split Mode: EQUAL, EXACT, PERCENT, SHARES, ADJUSTMENT
  const [splitType, setSplitType] = useState<GroupSplitType>('EQUAL');

  // Multi-payer support
  const [isMultiPayer, setIsMultiPayer] = useState(false);
  const [multiPayerAmounts, setMultiPayerAmounts] = useState<Record<string, string>>({});

  // Involvement Map: memberId -> boolean
  const [involvedMembers, setInvolvedMembers] = useState<Record<string, boolean>>({});

  // Custom Input Maps:
  const [exactAmounts, setExactAmounts] = useState<Record<string, string>>({});
  const [percentShares, setPercentShares] = useState<Record<string, string>>({});
  const [unitShares, setUnitShares] = useState<Record<string, string>>({});
  const [adjustmentAmounts, setAdjustmentAmounts] = useState<Record<string, string>>({});

  // Mini-calculator popover
  const [isCalcOpen, setIsCalcOpen] = useState(false);
  const [calcExpression, setCalcExpression] = useState('');

  // Filter bank/cash accounts eligible for payer
  const eligibleAccounts = useMemo(() => {
    return accounts.filter((a) => !a.isArchived && !a.isSystemDebtAccount && a.type !== 'debt');
  }, [accounts]);

  // Full-screen Account & Category selection screens
  const [isAccountPickerOpen, setIsAccountPickerOpen] = useState(false);
  const [isCategoryPickerOpen, setIsCategoryPickerOpen] = useState(false);
  const [accountSearch, setAccountSearch] = useState('');
  const [categorySearch, setCategorySearch] = useState('');

  const closeCategoryPicker = () => {
    keyboardManager.dismissKeyboard();
    setIsCategoryPickerOpen(false);
  };

  useRegisterOverlay(isOpen && isCalcOpen, 'group_expense_calculator', 'Expense Calculator', () => setIsCalcOpen(false));
  useRegisterOverlay(isOpen && isCategoryPickerOpen, 'group_expense_category_picker', 'Select Expense Category', closeCategoryPicker);

  const expenseCategories = useMemo(() => {
    return categories.filter((c) => c.type === 'expense');
  }, [categories]);

  const modalAccountsList = useMemo(() => {
    if (!accountSearch.trim()) return eligibleAccounts;
    const q = accountSearch.toLowerCase();
    return eligibleAccounts.filter(
      (a) => a.name.toLowerCase().includes(q) || a.type.toLowerCase().includes(q)
    );
  }, [eligibleAccounts, accountSearch]);

  const modalCategoriesList = useMemo(() => {
    if (!categorySearch.trim()) return expenseCategories;
    const q = categorySearch.toLowerCase();
    return expenseCategories.filter((c) => c.name.toLowerCase().includes(q));
  }, [expenseCategories, categorySearch]);

  const selectedAccount = useMemo(() => {
    return eligibleAccounts.find((a) => a.id === accountId);
  }, [eligibleAccounts, accountId]);

  const selectedCategory = useMemo(() => {
    return categories.find((c) => c.id === categoryId) || categories[0];
  }, [categories, categoryId]);

  const memberResolver = useMemo(() => createGroupMemberIdResolver(activeMembers), [activeMembers]);
  const currentMemberId = memberResolver(groupUser?.uid ?? 'user_me');
  const hasLegacySelf = activeMembers.some(member => member.memberId === 'user_me');
  const resolveMemberId = useMemo(() => (id: string) => id === 'user_me' && !hasLegacySelf
    ? currentMemberId
    : memberResolver(id), [currentMemberId, hasLegacySelf, memberResolver]);

  const uniqueMemberIds = useMemo(() => {
    const eligible = activeMembers.filter(member => member.status === 'active' || member.status === 'pending');
    const ids = activeMembers.length > 0
      ? eligible.map(member => member.memberId)
      : group.memberIds.map(resolveMemberId);
    if (existingExpense) {
      ids.push(resolveMemberId(existingExpense.paidBy), ...existingExpense.splits.map(split => resolveMemberId(split.memberId)));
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

  const storedSplits = useMemo(() => new Map(existingExpense?.splits.map(split => [
    resolveMemberId(split.memberId), split,
  ])), [existingExpense, resolveMemberId]);
  const storedAmountPaise = existingExpense ? rupeesToPaise(existingExpense.totalAmount) : null;
  const activeExistingPayers = useMemo(
    () => (existingExpense?.payers ?? []).filter(payer => payer.amountPaise > 0),
    [existingExpense],
  );
  const isMultiPayerEdit = activeExistingPayers.length > 1;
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
    setPaidBy(existingExpense ? resolveMemberId(existingExpense.paidBy) : currentMemberId);
    setDate(existingExpense?.date ?? toInputDate(new Date()));
    setTime(existingExpense ? existingExpense.time ?? '' : new Date().toLocaleTimeString('en-US', {
      hour: '2-digit', minute: '2-digit', hour12: true,
    }));
    setNote(existingExpense?.note ?? '');
    setCategoryId(existingExpense?.categoryId || 'cat_dining');
    setAccountId(existingExpense?.accountId || '');
    setIncludeMyShareInPersonal(existingExpense?.includeMyShareInPersonal !== false);
    setSplitType(existingExpense?.splitType ?? 'EQUAL');
    setIsMultiPayer(isMultiPayerEdit);
    setIsCalcOpen(false);
    setCalcExpression('');

    const payerMap: Record<string, string> = {};
    const existingPayerByMember = new Map(
      activeExistingPayers.map(p => [resolveMemberId(p.uid), paiseToRupees(p.amountPaise).toString()]),
    );

    const invMap: Record<string, boolean> = {};
    const exactMap: Record<string, string> = {};
    const pMap: Record<string, string> = {};
    const sMap: Record<string, string> = {};
    const adjMap: Record<string, string> = {};
    const equalPercentages = !existingExpense && uniqueMemberIds.length
      ? calculateExpenseSplitsPaise(10_000, 'equal', uniqueMemberIds.map(uid => ({ uid })))
      : new Map<string, number>();

    for (const uid of uniqueMemberIds) {
      const split = storedSplits.get(uid);
      invMap[uid] = !existingExpense || Boolean(split);
      exactMap[uid] = split?.amount.toString() ?? '';
      pMap[uid] = (split?.percentage ?? (equalPercentages.get(uid) ?? 0) / 100).toString();
      sMap[uid] = (split?.shares ?? 1).toString();
      adjMap[uid] = split?.adjustment !== undefined ? split.adjustment.toString() : '';
      payerMap[uid] = existingPayerByMember.get(uid) ?? '';
    }
    setInvolvedMembers(invMap);
    setExactAmounts(exactMap);
    setPercentShares(pMap);
    setUnitShares(sMap);
    setAdjustmentAmounts(adjMap);
    setMultiPayerAmounts(payerMap);
  }, [isOpen, hasInitialized, existingExpense, eligibleAccounts, uniqueMemberIds,
    storedSplits, resolveMemberId, currentMemberId, activeExistingPayers, isMultiPayerEdit]);

  const viewerName = userProfile?.name || 'You';
  const activeMemberIds = uniqueMemberIds.filter(uid => involvedMembers[uid]);
  const splitMode = splitModes[splitType];

  const payerResolution = useMemo(() => {
    try {
      const totalPaise = parseGroupRupeesToPaise(amountStr || '0');
      if (totalPaise <= 0) {
        return { payers: [] as Array<{ uid: string; displayName: string; amountPaise: number }>, totalPayerPaise: 0, isValid: false, errorMsg: 'Enter an amount greater than zero.' };
      }
      const enforceDepartedPayers = (payersList: Array<{ uid: string; amountPaise: number }>): string | undefined => {
        for (const depId of historicalDepartedIds) {
          const expected = historicalDepartedPaidPaise.get(depId) ?? 0;
          const actual = payersList.filter(p => p.uid === depId).reduce((s, p) => s + p.amountPaise, 0);
          if (expected !== actual) {
            const depName = departedMembersById.get(depId)?.displayName || 'Departed member';
            return `${depName} left or was removed, so their paid contribution (${formatINR(paiseToRupees(expected))}) cannot be changed.`;
          }
        }
        return undefined;
      };
      if (!isMultiPayer) {
        const displayName = paidBy === currentMemberId
          ? viewerName
          : getMemberDisplayName(paidBy, debts, viewerName, activeMembers);
        const list = [{ uid: paidBy, displayName, amountPaise: totalPaise }];
        const depErr = enforceDepartedPayers(list);
        const validMember = uniqueMemberIds.includes(paidBy);
        return {
          payers: list,
          totalPayerPaise: totalPaise,
          isValid: validMember && !depErr,
          errorMsg: depErr ?? (validMember ? undefined : 'Select a payer from this group.'),
        };
      }
      let sumPaise = 0;
      const rows: Array<{ uid: string; displayName: string; amountPaise: number }> = [];
      for (const uid of uniqueMemberIds) {
        const raw = multiPayerAmounts[uid]?.trim();
        if (!raw) continue;
        const paise = parseGroupRupeesToPaise(raw);
        if (paise > 0) {
          sumPaise += paise;
          rows.push({
            uid,
            displayName: uid === currentMemberId ? viewerName : getMemberDisplayName(uid, debts, viewerName, activeMembers),
            amountPaise: paise,
          });
        }
      }
      if (rows.length === 0) {
        return { payers: [], totalPayerPaise: 0, isValid: false, errorMsg: 'Enter payer contribution amounts.' };
      }
      if (sumPaise !== totalPaise) {
        return {
          payers: rows,
          totalPayerPaise: sumPaise,
          isValid: false,
          errorMsg: `Payer contributions (${formatINR(paiseToRupees(sumPaise))}) must equal total (${formatINR(paiseToRupees(totalPaise))}).`,
        };
      }
      const depErr = enforceDepartedPayers(rows);
      if (depErr) {
        return { payers: rows, totalPayerPaise: sumPaise, isValid: false, errorMsg: depErr };
      }
      return { payers: rows, totalPayerPaise: sumPaise, isValid: true };
    } catch (error) {
      return { payers: [], totalPayerPaise: 0, isValid: false, errorMsg: (error as Error).message };
    }
  }, [amountStr, isMultiPayer, paidBy, currentMemberId, viewerName, debts, activeMembers, uniqueMemberIds, multiPayerAmounts, historicalDepartedIds, historicalDepartedPaidPaise, departedMembersById]);

  const currentUserPaidAny = useMemo(
    () => payerResolution.payers.some(p => p.uid === currentMemberId && p.amountPaise > 0),
    [payerResolution.payers, currentMemberId],
  );

  const computedSplits = useMemo((): {
    splits: ExpenseSplit[];
    totalPaise: number;
    isValid: boolean;
    usesStoredSplits?: boolean;
    errorMsg?: string;
  } => {
    try {
      const totalPaise = parseGroupRupeesToPaise(amountStr || '0');
      const participants = activeMemberIds.map(uid => ({
        uid,
        amountPaise: splitMode === 'exact' ? parseGroupRupeesToPaise(exactAmounts[uid] || '0') : undefined,
        percentage: splitMode === 'percentage' ? Number(percentShares[uid] || '0') : undefined,
        shares: splitMode === 'shares' ? Number(unitShares[uid] || '1') : undefined,
        adjustmentPaise: splitMode === 'adjustment' ? parseGroupSignedRupeesToPaise(adjustmentAmounts[uid] || '0') : undefined,
      }));

      const usesStoredSplits = existingExpense?.splitType === splitType
        && storedAmountPaise === totalPaise
        && storedSplits.size === participants.length
        && participants.every(({ uid, amountPaise, percentage, shares, adjustmentPaise }) => {
          const split = storedSplits.get(uid);
          return split && (amountPaise === undefined || amountPaise === rupeesToPaise(split.amount))
            && (percentage === undefined || percentage === (split.percentage ?? 0))
            && (shares === undefined || shares === (split.shares ?? 1))
            && (adjustmentPaise === undefined || adjustmentPaise === rupeesToPaise(split.adjustment ?? 0));
        })
        && validateSplitAmounts(totalPaise, [...storedSplits.values()].map(split => ({
          amountPaise: rupeesToPaise(split.amount),
        }))).valid;

      const allocation = usesStoredSplits
        ? new Map([...storedSplits].map(([uid, split]) => [uid, rupeesToPaise(split.amount)]))
        : calculateExpenseSplitsPaise(totalPaise, splitMode, participants);
      const splits = participants.map(({ uid, percentage, shares, adjustmentPaise }) => ({
        uid,
        displayName: uid === currentMemberId ? viewerName : getMemberDisplayName(uid, debts, viewerName, activeMembers),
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
  }, [amountStr, activeMemberIds, exactAmounts, percentShares, unitShares, adjustmentAmounts, splitType, splitMode,
    existingExpense, storedAmountPaise, storedSplits, debts, viewerName, activeMembers, currentMemberId,
    historicalDepartedIds, historicalDepartedSplitPaise, departedMembersById]);

  // Mini Calculator evaluate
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

  // Toggle member involvement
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
        .filter(uid => uid !== targetMemberId)
        .reduce((sum, uid) => sum + parseGroupRupeesToPaise(exactAmounts[uid] || '0'), 0);
      const remainder = paiseToRupees(Math.max(0, amountPaise - otherTotalPaise));
      setExactAmounts(prev => ({ ...prev, [targetMemberId]: remainder.toString() }));
    } catch (error) {
      showToast((error as Error).message, 'error');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submissionInFlight.current) return;
    if (!title.trim()) {
      showToast('Please enter an expense title', 'error');
      return;
    }
    if (!payerResolution.isValid || payerResolution.payers.length === 0) {
      showToast(payerResolution.errorMsg || 'Please check payer amounts', 'error');
      return;
    }
    if (!computedSplits.isValid || computedSplits.splits.length === 0) {
      showToast(computedSplits.errorMsg || 'Please fix the split allocation', 'error');
      return;
    }

    submissionInFlight.current = true;
    setIsSubmitting(true);
    const fields = {
      title: title.trim(),
      date,
      time: time.trim() || undefined,
      categoryId,
      categoryName: categories.find(category => category.id === categoryId)?.name || 'General',
      description: note.trim() || undefined,
    };

    try {
      if (existingExpense) {
        const amountChanged = computedSplits.totalPaise !== storedAmountPaise;
        const payersChanged = isMultiPayer !== isMultiPayerEdit
          || payerResolution.payers.length !== activeExistingPayers.length
          || payerResolution.payers.some(p => {
            const prev = activeExistingPayers.find(old => resolveMemberId(old.uid) === p.uid);
            return !prev || prev.amountPaise !== p.amountPaise;
          });
        await editExpense(group.id, existingExpense.id, {
          ...fields,
          amountPaise: amountChanged ? computedSplits.totalPaise : undefined,
          payers: (amountChanged || payersChanged) ? payerResolution.payers : undefined,
          splits: computedSplits.usesStoredSplits ? undefined : computedSplits.splits,
          splitMode: existingExpense.splitType !== splitType ? splitMode : undefined,
        }, { accountId: accountId || undefined, includeMyShareInPersonal, time: time.trim() || undefined });

        showToast('Expense updated', 'success');
      } else {
        await addExpense({
          ...fields,
          groupId: group.id,
          amountRupees: amountStr,
          payers: payerResolution.payers.map(p => ({
            uid: p.uid,
            displayName: p.displayName,
            amountRupees: paiseToRupees(p.amountPaise).toString(),
          })),
          splitMode,
          participants: computedSplits.splits.map(({ uid, displayName, percentage, shares }) => ({
            uid,
            displayName,
            amountRupees: splitMode === 'exact' ? exactAmounts[uid] || '0' : undefined,
            percentage,
            shares,
            adjustmentRupees: splitMode === 'adjustment' ? adjustmentAmounts[uid] || '0' : undefined,
          })),
          paymentIntent: { accountId: accountId || undefined, includeMyShareInPersonal, time: time.trim() || undefined },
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

  return (<>
    <div
      aria-hidden={isCategoryPickerOpen || undefined}
      ref={element => { if (element) element.inert = isCategoryPickerOpen; }}
      className="fixed inset-0 z-50 bg-slate-50 dark:bg-slate-950 flex flex-col w-full h-full overflow-hidden animate-in fade-in duration-200 keyboard-aware-screen"
    >
      {/* Top App Bar */}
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
            disabled={!computedSplits.isValid || !payerResolution.isValid || isSubmitting}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1.5 transition-colors ${
              computedSplits.isValid && payerResolution.isValid && !isSubmitting
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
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

      {/* Main Full Screen Form Body */}
      <main className="flex-1 overflow-y-auto keyboard-aware-scroll overscroll-contain p-4 sm:p-6 lg:p-8">
        <form id={formId} onSubmit={handleSubmit} className="max-w-2xl mx-auto space-y-4">
          {hasHistoricalDeparted && (
            <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-bold">Departed member allocation locked</p>
                <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                  {historicalDepartedIds.map(id => departedMembersById.get(id)?.displayName || 'Former member').join(', ')}{' '}
                  left or was removed from this group. Their paid amount and split share cannot be altered, and edits are permitted only while every departed member&apos;s net balance stays ₹0.00.
                </p>
              </div>
            </div>
          )}

          {/* Title & Amount Container */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
                Description / Title
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Beach Shack Dinner, Taxi, Villa Booking"
                  className="w-full pl-9 pr-3 py-2.5 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-hidden focus:border-emerald-500"
                />
                <Receipt className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              </div>
            </div>

            {/* Total Amount + Mini-calculator toggle */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-slate-500 dark:text-slate-400">Total Amount (₹)</label>
                <button
                  type="button"
                  disabled={!isMultiPayer && departedMembersById.has(paidBy)}
                  onClick={() => setIsCalcOpen(!isCalcOpen)}
                  className={`text-[11px] font-semibold flex items-center gap-1 px-2 py-0.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    isCalcOpen
                      ? 'bg-emerald-500 text-white'
                      : 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                  }`}
                >
                  <Calculator className="w-3.5 h-3.5" />
                  Mini Calc
                </button>
              </div>

              <div className="relative">
                <div className="absolute left-3.5 top-2.5 text-lg font-bold text-emerald-600 dark:text-emerald-400">₹</div>
                <input
                  type="number"
                  step="0.01"
                  required
                  min="0.01"
                  disabled={!isMultiPayer && departedMembersById.has(paidBy)}
                  title={!isMultiPayer && departedMembersById.has(paidBy) ? 'Total is locked while paid by a departed member' : undefined}
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  placeholder="0.00"
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-xl font-black text-slate-900 dark:text-white tabular-nums placeholder:text-slate-400 focus:outline-hidden focus:border-emerald-500 disabled:opacity-60 disabled:cursor-not-allowed"
                />
              </div>

              {/* Inline Mini-Calculator Drawer */}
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
                  {/* Quick helper buttons */}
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

          {/* Payer Selector (Single or Multiple Payers) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400">Paid By</label>
              <button
                type="button"
                disabled={hasDepartedPayer}
                title={hasDepartedPayer ? 'Payer structure is locked because a departed member contributed' : undefined}
                onClick={() => {
                  const next = !isMultiPayer;
                  setIsMultiPayer(next);
                  if (next && Object.values(multiPayerAmounts).every(v => !v?.trim()) && amountStr.trim()) {
                    setMultiPayerAmounts(prev => ({ ...prev, [paidBy]: amountStr }));
                  }
                }}
                className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  isMultiPayer
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {isMultiPayer ? 'Multiple Payers On' : 'Multiple Payers'}
              </button>
            </div>

            {!isMultiPayer ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {uniqueMemberIds.map((mId) => {
                  const departedMember = departedMembersById.get(mId);
                  const isPayerSelectionLocked = Boolean(departedMember) || (hasDepartedPayer && paidBy !== mId);
                  if (mId === currentMemberId) {
                    const isSelected = paidBy === currentMemberId;
                    return (
                      <button
                        key={mId}
                        type="button"
                        disabled={isPayerSelectionLocked}
                        onClick={() => setPaidBy(mId)}
                        className={`p-2.5 rounded-xl border text-left flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 font-bold'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                        }`}
                      >
                        <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shrink-0">
                          You
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold truncate">You ({userProfile?.name || 'Me'})</p>
                        </div>
                      </button>
                    );
                  }
                  const name = getMemberDisplayName(mId, debts, userProfile?.name || 'You', activeMembers);
                  const isSelected = paidBy === mId;
                  return (
                    <button
                      key={mId}
                      type="button"
                      disabled={isPayerSelectionLocked}
                      title={departedMember ? `Departed (${departedMember.status}) — payer locked` : undefined}
                      onClick={() => setPaidBy(mId)}
                      className={`p-2.5 rounded-xl border text-left flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                        isSelected
                          ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 font-bold'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                      }`}
                    >
                      <div className="w-6 h-6 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 flex items-center justify-center text-xs font-bold shrink-0">
                        {name[0]?.toUpperCase() || 'M'}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold truncate">
                          {name}{departedMember ? ` (${departedMember.status === 'left' ? 'Left' : 'Removed'})` : ''}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40">
                {uniqueMemberIds.map((mId) => {
                  const departedMember = departedMembersById.get(mId);
                  const name = mId === currentMemberId
                    ? `You (${userProfile?.name || 'Me'})`
                    : getMemberDisplayName(mId, debts, userProfile?.name || 'You', activeMembers);
                  return (
                    <div key={mId} className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                        {name}{departedMember ? ` (${departedMember.status === 'left' ? 'Left' : 'Removed'} • locked)` : ''}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <div className="relative">
                          <span className="absolute left-2 top-1.5 text-xs text-slate-400">₹</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder="0.00"
                            disabled={Boolean(departedMember)}
                            value={multiPayerAmounts[mId] || ''}
                            onChange={(e) => setMultiPayerAmounts(prev => ({ ...prev, [mId]: e.target.value }))}
                            className="w-24 pl-5 pr-2 py-1 bg-white dark:bg-slate-900 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-right tabular-nums focus:outline-hidden focus:border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(departedMember)}
                          onClick={() => {
                            try {
                              const totalPaise = parseGroupRupeesToPaise(amountStr || '0');
                              const otherSum = uniqueMemberIds
                                .filter(id => id !== mId)
                                .reduce((sum, id) => sum + parseGroupRupeesToPaise(multiPayerAmounts[id] || '0'), 0);
                              const rem = paiseToRupees(Math.max(0, totalPaise - otherSum));
                              setMultiPayerAmounts(prev => ({ ...prev, [mId]: rem > 0 ? rem.toString() : '' }));
                            } catch (err) {
                              showToast((err as Error).message, 'error');
                            }
                          }}
                          className="px-1.5 py-1 text-[10px] font-bold rounded bg-slate-200 dark:bg-slate-700 hover:bg-emerald-500 hover:text-white text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Fill
                        </button>
                      </div>
                    </div>
                  );
                })}
                {!payerResolution.isValid && payerResolution.errorMsg && (
                  <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 pt-1">
                    {payerResolution.errorMsg}
                  </p>
                )}
              </div>
            )}
            {!isMultiPayer && !payerResolution.isValid && payerResolution.errorMsg && (
              <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                {payerResolution.errorMsg}
              </p>
            )}
          </div>

          {/* DUAL-ENTRY LOGIC: Personal Expense Category & Payment Account */}
          <div className="p-3.5 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-2.5">
            {currentUserPaidAny ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 shrink-0">
                    <CreditCard className="w-3.5 h-3.5 text-slate-400" />
                    Paid from Account
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountSearch('');
                      setIsAccountPickerOpen(true);
                    }}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 transition-all cursor-pointer shadow-xs max-w-[200px]"
                  >
                    {selectedAccount && <AccountAvatar account={selectedAccount} size="xs" />}
                    <span className="truncate flex-1 text-left">{selectedAccount?.name || 'Debt ledger only'}</span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">Change</span>
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 shrink-0">
                    <Tag className="w-3.5 h-3.5 text-slate-400" />
                    Category for Your Share
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCategorySearch('');
                      setIsCategoryPickerOpen(true);
                    }}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 transition-all cursor-pointer shadow-xs max-w-[200px]"
                  >
                    {selectedCategory && (
                      <div
                        className="w-4 h-4 rounded-md flex items-center justify-center text-white shrink-0 text-[10px]"
                        style={{ backgroundColor: selectedCategory.color }}
                      >
                        <IconRenderer name={selectedCategory.icon} className="w-2.5 h-2.5" />
                      </div>
                    )}
                    <span className="truncate flex-1 text-left">{selectedCategory?.name || 'Select Category'}</span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">Change</span>
                  </button>
                </div>

                <p className="text-[10px] text-slate-500 leading-relaxed">
                  {selectedAccount
                    ? 'The selected account records your payment. Group balances appear in the Debt Ledger.'
                    : 'Group balances appear in the Debt Ledger.'}
                </p>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 shrink-0">
                    <Tag className="w-3.5 h-3.5 text-slate-400" />
                    Category for Your Share
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCategorySearch('');
                      setIsCategoryPickerOpen(true);
                    }}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-emerald-500 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 transition-all cursor-pointer shadow-xs max-w-[200px]"
                  >
                    {selectedCategory && (
                      <div
                        className="w-4 h-4 rounded-md flex items-center justify-center text-white shrink-0 text-[10px]"
                        style={{ backgroundColor: selectedCategory.color }}
                      >
                        <IconRenderer name={selectedCategory.icon} className="w-2.5 h-2.5" />
                      </div>
                    )}
                    <span className="truncate flex-1 text-left">{selectedCategory?.name || 'Select Category'}</span>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">Change</span>
                  </button>
                </div>

                <p className="text-[10px] text-slate-500 leading-relaxed">
                  💡 <strong>Dual-Entry:</strong> ₹0 deducted from bank accounts now. Your calculated share is logged under personal expenses, and added as a payable debt to {getMemberDisplayName(paidBy, debts, viewerName, activeMembers)}.
                </p>
              </>
            )}

            <label className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/60 dark:border-slate-700/60 cursor-pointer">
              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Log my share as personal expense in Passbook
              </span>
              <input
                type="checkbox"
                checked={includeMyShareInPersonal}
                onChange={(e) => setIncludeMyShareInPersonal(e.target.checked)}
                className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4 cursor-pointer"
              />
            </label>
          </div>

          {/* Split Mode Picker */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-slate-500 dark:text-slate-400">Split Method</label>
              <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                {activeMemberIds.length} member{activeMemberIds.length !== 1 ? 's' : ''} involved
              </span>
            </div>

            <div className="grid grid-cols-5 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-2xl text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setSplitType('EQUAL')}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1 cursor-pointer ${
                  splitType === 'EQUAL'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-bold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                }`}
              >
                <Divide className="w-3 h-3" />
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
                <Percent className="w-3 h-3" />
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
                <Hash className="w-3 h-3" />
                <span>Shares</span>
              </button>

              <button
                type="button"
                onClick={() => setSplitType('ADJUSTMENT')}
                className={`py-2 rounded-xl transition-all flex items-center justify-center gap-0.5 cursor-pointer ${
                  splitType === 'ADJUSTMENT'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-bold'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                }`}
              >
                <span>+/- Adj</span>
              </button>
            </div>
          </div>

          {/* Members Breakdown & Custom Share Inputs */}
          <div className="space-y-2 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 bg-slate-50/50 dark:bg-slate-800/40">
            {uniqueMemberIds.map((mId) => {
              const departedMember = departedMembersById.get(mId);
              const isDeparted = Boolean(departedMember);
              const name = mId === currentMemberId ? viewerName : getMemberDisplayName(mId, debts, viewerName, activeMembers);
              const isInvolved = !!involvedMembers[mId];
              const computedSplit = computedSplits.splits.find(split => split.uid === mId);

              return (
                <div
                  key={mId}
                  className={`flex items-center justify-between gap-3 p-2 rounded-xl transition-colors ${
                    isInvolved
                      ? 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80 shadow-xs'
                      : 'opacity-50 hover:opacity-80'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={isInvolved}
                      disabled={isDeparted}
                      title={isDeparted ? 'Departed member involvement is locked in historical expenses' : undefined}
                      onChange={() => !isDeparted && toggleMemberInvolvement(mId)}
                      className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {name} {mId === currentMemberId ? '(You)' : ''}
                        {departedMember && (
                          <span className="ml-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                            ({departedMember.status === 'left' ? 'Left' : 'Removed'} • Locked)
                          </span>
                        )}
                      </p>
                      {isInvolved && computedSplit && (
                        <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-bold tabular-nums">
                          Share: {formatINR(paiseToRupees(computedSplit.amountPaise))}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Mode-Specific Member Inputs */}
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
                              disabled={isDeparted}
                              value={exactAmounts[mId] || ''}
                              onChange={(e) =>
                                !isDeparted && setExactAmounts({ ...exactAmounts, [mId]: e.target.value })
                              }
                              className="w-24 pl-5 pr-2 py-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-right focus:outline-hidden focus:border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={isDeparted}
                            title={isDeparted ? 'Departed member share is locked' : 'Fill remaining balance to this person'}
                            onClick={() => !isDeparted && handleAutoFillRemainder(mId)}
                            className="p-1 text-[10px] bg-slate-200 dark:bg-slate-700 hover:bg-emerald-500 hover:text-white rounded text-slate-700 dark:text-slate-300 font-bold disabled:opacity-40 disabled:cursor-not-allowed"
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
                            disabled={isDeparted}
                            value={percentShares[mId] || ''}
                            onChange={(e) =>
                              !isDeparted && setPercentShares({ ...percentShares, [mId]: e.target.value })
                            }
                            className="w-20 pl-2 pr-5 py-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-right focus:outline-hidden focus:border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                          />
                          <span className="absolute right-2 top-1.5 text-xs text-slate-400">%</span>
                        </div>
                      )}

                      {splitType === 'SHARES' && (
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            disabled={isDeparted}
                            value={unitShares[mId] || '1'}
                            onChange={(e) =>
                              !isDeparted && setUnitShares({ ...unitShares, [mId]: e.target.value })
                            }
                            className="w-16 px-2 py-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-center focus:outline-hidden focus:border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                          />
                          <span className="text-xs text-slate-500">share{parseFloat(unitShares[mId] || '1') !== 1 ? 's' : ''}</span>
                        </div>
                      )}

                      {splitType === 'ADJUSTMENT' && (
                        <div className="relative">
                          <span className="absolute left-2 top-1.5 text-xs text-slate-400">±₹</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="+0 / -0"
                            disabled={isDeparted}
                            value={adjustmentAmounts[mId] || ''}
                            onChange={(e) =>
                              !isDeparted && setAdjustmentAmounts({ ...adjustmentAmounts, [mId]: e.target.value })
                            }
                            className="w-24 pl-7 pr-2 py-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-right tabular-nums focus:outline-hidden focus:border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Validation Warning / Error Notice */}
          {!computedSplits.isValid && computedSplits.errorMsg && (
            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center gap-2 text-xs font-medium text-amber-800 dark:amber-300">
              <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
              <span>{computedSplits.errorMsg}</span>
            </div>
          )}

          {/* Date, Time & Note */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Date</label>
              <button
                type="button"
                onClick={() => setIsDatePickerOpen(true)}
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white flex items-center justify-between hover:border-emerald-500 cursor-pointer"
              >
                <span className="tabular-nums">
                  {date ? formatToM3Date(new Date(date)) : 'Select Date'}
                </span>
                <Calendar className="w-3.5 h-3.5 text-emerald-500 shrink-0 ml-1" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Time</label>
              <div className="relative">
                <input
                  type="time"
                  value={toHtmlTimeInput(time)}
                  onChange={(e) => setTime(fromHtmlTimeInput(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white tabular-nums focus:outline-hidden focus:border-emerald-500"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">Optional Note</label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Notes or bill info"
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white focus:outline-hidden"
              />
            </div>
          </div>
        </form>
      </main>

      <div className="shrink-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200/80 dark:border-slate-800 modal-bottom-actions">
        <div className="max-w-2xl mx-auto px-4 sm:px-6 pt-3">
          <button
            type="submit"
            form={formId}
            disabled={!computedSplits.isValid || !payerResolution.isValid || isSubmitting}
            className={`w-full py-3.5 rounded-2xl font-black text-sm flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer ${
              computedSplits.isValid && payerResolution.isValid && !isSubmitting
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-500/25 active:scale-[0.99]'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
            }`}
          >
            <Check className="w-4 h-4 stroke-[2.5]" />
            <span>{existingExpense ? 'Save Changes' : 'Save Expense'}</span>
          </button>
        </div>
      </div>

      {/* FULL-SCREEN Account Selection (Grouped by Banks, Credit Cards, Wallets) */}
      <AccountSelectFullScreenModal
        isOpen={isAccountPickerOpen}
        onClose={() => setIsAccountPickerOpen(false)}
        onSelect={(acc) => {
          setAccountId(acc.id);
          setIsAccountPickerOpen(false);
        }}
        selectedAccountId={accountId}
        title="Select Payment Bank Account"
        subtitle="Grouped by Bank Accounts, Credit Cards, and Wallets"
      />

      {/* Material 3 Date Picker Dialog */}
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

    {/* FULL-SCREEN Category Selection (Accommodates up to 16 items with compact icons and labels) */}
    {isCategoryPickerOpen && (
      <div role="dialog" aria-modal="true" aria-label="Select Expense Category"
        className="fixed inset-0 z-70 bg-white dark:bg-slate-900 overflow-hidden overscroll-contain animate-in fade-in duration-150">
        <div className="absolute inset-0 flex flex-col overflow-hidden keyboard-aware-screen keyboard-aware-overlay">
          <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 pt-[calc(0.875rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] border-b border-slate-100 dark:border-slate-800 shrink-0">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={closeCategoryPicker}
                className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                title="Back to Entry"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div>
                <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <span>Select Expense Category</span>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                    {expenseCategories.length}
                  </span>
                </h3>
                <p className="text-xs text-slate-400">Tap any category to select and return</p>
              </div>
            </div>
            <button
              type="button"
              onClick={closeCategoryPicker}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto keyboard-aware-scroll overscroll-contain modal-footer-safe">
            <div className="sticky top-0 z-10 px-4 sm:px-6 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800">
              <div className="relative max-w-xl mx-auto">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  autoFocus
                  aria-label="Search expense categories"
                  placeholder="Search category name..."
                  value={categorySearch}
                  onChange={(e) => setCategorySearch(e.target.value)}
                  className="w-full pl-9 pr-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="p-3 sm:p-5">
              <div className="grid grid-cols-4 sm:grid-cols-4 md:grid-cols-4 gap-2 sm:gap-2.5 max-w-4xl mx-auto">
                {modalCategoriesList.map((cat) => {
                  const isSelected = cat.id === categoryId;

                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setCategoryId(cat.id);
                        closeCategoryPicker();
                      }}
                      className={`p-2 sm:p-2.5 rounded-2xl border flex flex-col items-center justify-between text-center transition-all cursor-pointer min-h-[76px] sm:min-h-[82px] relative overflow-hidden active:scale-95 ${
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
                        className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl flex items-center justify-center text-white mb-1 shadow-xs shrink-0"
                        style={{ backgroundColor: cat.color }}
                      >
                        <IconRenderer name={cat.icon} className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                      </div>
                      <span className="text-[10px] sm:text-[11px] font-bold truncate w-full leading-tight block">
                        {cat.name}
                      </span>
                      <span className="text-[9px] text-slate-400 font-medium truncate w-full mt-0.5 block capitalize">
                        {cat.type}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    )}
  </>);
};
