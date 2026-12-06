import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useApp, useAppUI } from '../../context/AppContext';
import type { Transaction, TransactionType } from '../../types';
import { toInputDate, formatIndianNumberInput, parseLocalCalendarDate } from '../../utils/formatters';
import { isDebtFundingAccount } from '../../utils/individualDebtEdit';
import {
  getOrdinaryTransactionIssue, getTransactionEditPolicy, invalidTransactionAmount, invalidTransactionPrecision, isOrdinaryTransactionAccount, planTransactionEdit,
} from '../../utils/transactionIntegrity';
import { IconRenderer } from '../common/IconRenderer';
import { AccountAvatar } from '../common/AccountAvatar';
import { AccountSelectFullScreenModal } from '../common/AccountSelectFullScreenModal';
import { MaterialDatePickerDialog } from '../common/MaterialDatePickerDialog';
import { MaterialTimePickerDialog, formatTime12h } from '../common/MaterialTimePickerDialog';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import { hapticsService } from '../../services/hapticsService';
import { keyboardManager } from '../../services/keyboardManager';
import {
  ArrowLeft,
  ArrowDownRight,
  ArrowUpRight,
  ArrowLeftRight,
  Check,
  Tag,
  Trash2,
  Search,
  ChevronDown,
  Calendar,
  Clock,
  Lock,
  Unlink,
  AlertTriangle,
  X,
} from 'lucide-react';

interface TransactionModalProps {
  initialTransaction?: Transaction | null;
  onClose?: () => void;
}

// Mount a fresh form for each opening and edited transaction identity.
export const TransactionModal: React.FC<TransactionModalProps> = ({ initialTransaction, onClose }) => {
  const { transactionOpening } = useAppUI();
  if (initialTransaction !== undefined ? !initialTransaction : !transactionOpening) return null;
  return (
    <TransactionForm
      key={initialTransaction ? `edit:${initialTransaction.id}` : transactionOpening?.id}
      initialTransaction={initialTransaction}
      onClose={onClose}
      openingType={transactionOpening?.type ?? 'expense'}
      openingAccountId={transactionOpening?.accountId ?? null}
      autofocusAmount={transactionOpening?.autofocusAmount === true}
    />
  );
};

const isAmountText = (value: string) => /^(?:\d*|\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?$/.test(value);
const readAmount = (value: string) => isAmountText(value) ? Number(value.replace(/,/g, '')) : NaN;
const DEFAULT_TAG_SUGGESTIONS = ['UPI', 'Card', 'Cash', 'Food', 'Bill'] as const;
const SYSTEM_TAGS = new Set([
  'adjustment', 'autorecurring', 'balanceadjustment', 'borrowed', 'capitalgains', 'capitalreturn',
  'creditcardpayment', 'debt', 'emi', 'group expense', 'groupexpense', 'investment', 'lent',
  'manualrun', 'paid', 'prepayment', 'principal', 'received', 'recurring', 'repayment', 'scheduled',
  'sharedexpensediffers', 'sharedsettlementdiffers',
]);

const isUserFacingTag = (transaction: Transaction, rawTag: string) => {
  const normalized = rawTag.trim().replace(/^#/, '').trim().toLocaleLowerCase();
  if (!normalized || SYSTEM_TAGS.has(normalized)) return false;
  return !transaction.debtId && !transaction.loanId && !transaction.investmentId &&
    !transaction.investmentTransactionId && !transaction.groupExpenseId &&
    !transaction.groupSettlementId && !transaction.groupPostingKey &&
    !transaction.parentTransactionId && !transaction.linkedExistingSettlement &&
    !transaction.isHistoricalGroupPayment && transaction.groupSettlementAdjustmentPaise === undefined &&
    !transaction.isBalanceAdjustment;
};

const buildTagSuggestions = (transactions: readonly Transaction[], limit = DEFAULT_TAG_SUGGESTIONS.length): string[] => {
  const counts = new Map<string, { label: string; count: number; firstSeen: number }>();
  let firstSeen = 0;
  transactions.forEach(transaction => {
    const seenInTransaction = new Set<string>();
    (transaction.tags ?? []).forEach(rawTag => {
      const label = rawTag.trim().replace(/^#/, '').trim();
      if (!isUserFacingTag(transaction, rawTag)) return;
      const key = label.toLocaleLowerCase();
      if (seenInTransaction.has(key)) return;
      seenInTransaction.add(key);
      const current = counts.get(key);
      if (current) {
        current.count += 1;
      } else {
        counts.set(key, { label, count: 1, firstSeen: firstSeen++ });
      }
    });
  });

  const ranked = [...counts.values()]
    .sort((a, b) => b.count - a.count || a.firstSeen - b.firstSeen)
    .map(item => item.label);
  const used = new Set(ranked.map(label => label.toLocaleLowerCase()));
  const fallback = DEFAULT_TAG_SUGGESTIONS.filter(label => !used.has(label.toLocaleLowerCase()));
  return [...ranked, ...fallback].slice(0, limit);
};

const dateTimeClass = 'flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-left text-sm font-semibold tabular-nums text-slate-900 shadow-xs dark:border-slate-800 dark:bg-slate-900 dark:text-white focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-60';

function SelectionCard({ label, value, icon, disabled, onClick }: { label: string; value: string; icon?: React.ReactNode; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} aria-label={`${label}, ${value}`} aria-haspopup="dialog"
      className="flex min-h-[76px] min-w-0 flex-col justify-center gap-0.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2.5 text-left dark:border-slate-800 dark:bg-slate-900 focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-60">
      <span className="text-xs font-medium text-slate-600 dark:text-slate-300">{label}</span>
      <span className="flex w-full min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white">
        {icon && <span aria-hidden="true" className="shrink-0">{icon}</span>}
        <span className="min-w-0 flex-1 line-clamp-2 break-words">{value}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-slate-600 dark:text-slate-300" />
      </span>
    </button>
  );
}

const TransactionForm: React.FC<TransactionModalProps & {
  openingType: TransactionType;
  openingAccountId: string | null;
  autofocusAmount: boolean;
}> = ({ initialTransaction, onClose, openingType, openingAccountId, autofocusAmount }) => {
  const {
    closeTransactionModal,
    accounts,
    debts,
    transactions,
    holdings,
    groupExpenses,
    groupSettlementLinks,
    categories,
    settings,
    addTransaction,
    updateTransaction,
    deleteTransaction,
    isLinkedGroupDeletedLocally,
    unlinkTransactionFromDeletedGroup,
    showToast,
  } = useApp();

  const hasSubmitted = useRef(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const submitErrorRef = useRef<HTMLParagraphElement | null>(null);
  const autofocusAttempted = useRef(false);
  const [isDeletedLinkedGroup, setIsDeletedLinkedGroup] = useState(false);
  const [isUnlinking, setIsUnlinking] = useState(false);
  const policy = useMemo(() => initialTransaction && getTransactionEditPolicy(
    { accounts, debts, transactions, holdings, groupExpenses, groupSettlementLinks },
    transactions.find(tx => tx.id === initialTransaction.id) ?? initialTransaction,
  ), [initialTransaction, accounts, debts, transactions, holdings, groupExpenses, groupSettlementLinks]);
  const isGroupExpenseLinked = policy?.kind === 'group';
  const isInvestmentLinked = policy?.kind === 'investment';
  const isManagedPosting = policy?.kind === 'managed';
  const isCardPayment = policy?.kind === 'cardPayment';
  const debtEdit = policy?.kind === 'debt' ? policy.eligibility : undefined;
  const financialFieldsLocked = isGroupExpenseLinked || isInvestmentLinked || isManagedPosting;
  const amountDateLocked = financialFieldsLocked || (debtEdit != null && !debtEdit.canEditAmountDate);
  const metadataLocked = isInvestmentLinked || isManagedPosting || debtEdit != null || (policy?.kind === 'group' && policy.noteOnly);
  const typeLocked = financialFieldsLocked || Boolean(debtEdit) || isCardPayment;
  const saveDisabled = debtEdit != null && !debtEdit.eligible;

  const eligibleAccounts = useMemo(() => accounts.filter(isOrdinaryTransactionAccount), [accounts]);
  const defaultCategoryId = (transactionType: TransactionType) => {
    if (transactionType === 'transfer') return '';
    const preferredId = transactionType === 'expense' ? settings.defaultExpenseCategoryId : settings.defaultIncomeCategoryId;
    return (categories.find(category => category.type === transactionType && category.id === preferredId) ??
      categories.find(category => category.type === transactionType))?.id ?? '';
  };
  const [entry, setEntry] = useState(() => {
    if (initialTransaction) {
      const originalDate = initialTransaction.date;
      const calendarDay = /^(\d{4}-\d{2}-\d{2})[T ]/.exec(originalDate)?.[1] ?? originalDate;
      return {
        type: initialTransaction.type,
        amount: String(initialTransaction.amount),
        date: /^\d{2}\/\d{2}\/\d{4}$/.test(calendarDay) ? toInputDate(calendarDay) : calendarDay,
        time: initialTransaction.time,
        fromAccountId: initialTransaction.fromAccountId,
        toAccountId: initialTransaction.toAccountId ?? '',
        categoryId: initialTransaction.categoryId ?? '',
        note: initialTransaction.note ?? '',
        tagsInput: initialTransaction.tags?.join(', ') ?? '',
      };
    }
    const now = new Date();
    const orderedAccounts = [...eligibleAccounts].sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
    const fromAccount = openingAccountId !== null
      ? orderedAccounts.find(account => account.id === openingAccountId)
      : orderedAccounts.find(account => account.id === settings.defaultAccountId) ?? orderedAccounts[0];
    return {
      type: openingType,
      amount: '',
      date: toInputDate(now),
      time: formatTime12h(now),
      fromAccountId: fromAccount?.id ?? '',
      toAccountId: fromAccount ? orderedAccounts.find(account => account.id !== fromAccount.id)?.id ?? '' : '',
      categoryId: defaultCategoryId(openingType),
      note: '',
      tagsInput: '',
    };
  });
  const [submitIssue, setSubmitIssue] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const { type, amount, date, time, fromAccountId, toAccountId, categoryId, note, tagsInput } = entry;
  const updateEntry = (updates: Partial<typeof entry>) => {
    setEntry(current => ({ ...current, ...updates }));
    setSubmitIssue('');
  };
  const selectType = (nextType: TransactionType) => {
    if (nextType === type) return;
    const categoryMatches = categories.some(category => category.id === categoryId && category.type === nextType);
    let nextCategory = categoryId;
    if (nextType !== 'transfer' && !categoryMatches) nextCategory = initialTransaction ? '' : defaultCategoryId(nextType);
    updateEntry({ type: nextType, categoryId: nextCategory });
  };
  const calendarDate = parseLocalCalendarDate(date);
  const formattedDateDisplay = calendarDate ? date.split('-').reverse().join('/') : 'Select date';
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [isTimePickerOpen, setIsTimePickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [allAccountsTarget, setAllAccountsTarget] = useState<'from' | 'to' | null>(null);
  const [isAllCategoriesOpen, setIsAllCategoriesOpen] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const hasNestedPicker = !!allAccountsTarget || isAllCategoriesOpen || isDatePickerOpen || isTimePickerOpen;

  useEffect(() => {
    // An entry can open from a screen whose search field still has focus.
    keyboardManager.dismissKeyboard();
  }, []);

  useEffect(() => {
    if (initialTransaction || !autofocusAmount || autofocusAttempted.current) return;
    autofocusAttempted.current = true;
    let frame = 0;
    let active = true;
    const focusAmount = () => { if (active) amountInputRef.current?.focus({ preventScroll: true }); };
    if (typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(focusAmount); });
    } else {
      window.setTimeout(focusAmount, 0);
    }
    return () => { active = false; if (frame) cancelAnimationFrame(frame); };
  }, [autofocusAmount, initialTransaction]);

  const filteredCategories = useMemo(() => categories.filter(category => category.type === type)
    .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999)), [categories, type]);
  // Recompute from the current transaction list so newly saved tags are reflected
  // immediately, even when a storage update preserves the array identity.
  const suggestedTags = buildTagSuggestions(transactions);

  useEffect(() => {
    let active = true;
    if (!initialTransaction || !isGroupExpenseLinked) {
      setIsDeletedLinkedGroup(false);
      return;
    }
    void isLinkedGroupDeletedLocally(initialTransaction).then((deleted) => {
      if (active) setIsDeletedLinkedGroup(deleted);
    }).catch(() => {
      if (active) setIsDeletedLinkedGroup(false);
    });
    return () => { active = false; };
  }, [initialTransaction, isGroupExpenseLinked, isLinkedGroupDeletedLocally]);

  const handleClose = () => {
    keyboardManager.dismissKeyboard();
    if (initialTransaction) onClose?.();
    else closeTransactionModal();
  };

  // Register TransactionModal and its internal dialog pickers with unique non-colliding IDs
  useRegisterOverlay(
    true,
    initialTransaction ? 'transaction_edit_modal' : 'transaction_modal',
    initialTransaction ? 'Edit Transaction' : 'Record Transaction',
    handleClose
  );
  const closeCategoryPicker = () => {
    keyboardManager.dismissKeyboard();
    setIsAllCategoriesOpen(false);
  };
  useRegisterOverlay(isAllCategoriesOpen, 'transaction_categories_modal', 'Select Category', closeCategoryPicker);

  const reject = (reason: string) => {
    setSubmitIssue(reason);
    return false;
  };

  const submitTransaction = () => {
    const committedTags = tagsInput.split(',').map(tag => tag.trim()).filter(Boolean);
    const pendingTag = tagDraft.trim();
    const tags = pendingTag && !committedTags.some(tag => tag.toLocaleLowerCase() === pendingTag.toLocaleLowerCase())
      ? [...committedTags, pendingTag]
      : committedTags;
    if (/^\d+(?:,\d{2,3})*(?:\.\d{3,})$/.test(amount.replace(/,/g, ''))) return reject(invalidTransactionPrecision);
    const parsedAmount = readAmount(amount);
    if (initialTransaction && (financialFieldsLocked || debtEdit)) {
      const updates: Partial<Transaction> = { note: note.trim() };
      if (debtEdit) {
        if (debtEdit.canEditAmountDate) {
          updates.amount = parsedAmount;
          updates.date = date;
        }
        if (debtEdit.fundingSide === 'from') updates.fromAccountId = fromAccountId;
        if (debtEdit.fundingSide === 'to') updates.toAccountId = toAccountId;
      } else if (!metadataLocked) {
        updates.time = time;
        updates.tags = tags;
      }
      return updateTransaction(initialTransaction.id, updates, setSubmitIssue);
    }

    if (initialTransaction && isCardPayment) {
      const updates = {
        amount: parsedAmount, date, time, note: note.trim(), tags, fromAccountId, toAccountId,
        fromAccountName: fromAccountId === initialTransaction.fromAccountId ? initialTransaction.fromAccountName : selectedFromAccount?.name ?? '',
        toAccountName: toAccountId === initialTransaction.toAccountId ? initialTransaction.toAccountName : selectedToAccount?.name,
      };
      const plan = planTransactionEdit({ accounts, categories, debts, transactions, holdings, groupExpenses, groupSettlementLinks }, initialTransaction.id, updates);
      if (plan.kind === 'reject') return reject(plan.reason);
      return updateTransaction(initialTransaction.id, updates, setSubmitIssue);
    }

    const isTransfer = type === 'transfer';
    const fields = {
      date,
      time,
      amount: parsedAmount,
      type,
      categoryId: isTransfer ? undefined : categoryId,
      fromAccountId,
      toAccountId: isTransfer ? toAccountId : undefined,
    };
    const issue = getOrdinaryTransactionIssue({ accounts, categories }, fields, initialTransaction ?? undefined);
    if (issue) return reject(issue);
    const originalTransferFlag = initialTransaction?.isInvestmentTransfer;
    const transaction = {
      ...fields,
      categoryName: isTransfer ? 'Transfer' : selectedCategory?.name,
      fromAccountName: selectedFromAccount?.name ?? '',
      toAccountName: isTransfer ? selectedToAccount?.name : undefined,
      note: note.trim(),
      tags,
      isInvestmentTransfer: isTransfer
        ? (initialTransaction?.type === 'transfer' ? originalTransferFlag : originalTransferFlag ?? true)
        : false,
    };
    return initialTransaction
      ? updateTransaction(initialTransaction.id, transaction, setSubmitIssue)
      : addTransaction(transaction, setSubmitIssue);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (saveDisabled || hasSubmitted.current) return;
    hasSubmitted.current = true;
    let accepted = false;
    try {
      accepted = submitTransaction();
    } finally {
      if (!accepted) hasSubmitted.current = false;
    }
    // Acceptance is synchronous. The existing storage writer handles durability.
    if (accepted) {
      hapticsService.notificationSuccess();
      handleClose();
    }
  };

  const handleDelete = () => {
    if (!initialTransaction) return;
    if (isGroupExpenseLinked) {
      showToast(
        'Cannot delete from Passbook alone. Delete this expense from Split Expenses instead.',
        'error'
      );
      return;
    }
    if (deleteTransaction(initialTransaction.id)) handleClose();
  };

  const parsedAmtNum = readAmount(amount);
  const amountIssue = submitIssue === invalidTransactionAmount || submitIssue === invalidTransactionPrecision
    ? submitIssue
    : '';
  const selectedFromAccount = accounts.find((a) => a.id === fromAccountId);
  const selectedToAccount = accounts.find((a) => a.id === toAccountId);
  const selectedCategory = categories.find((c) => c.id === categoryId);

  useEffect(() => {
    if (!submitIssue) return;
    if (amountIssue) {
      amountInputRef.current?.focus({ preventScroll: true });
    } else {
      submitErrorRef.current?.focus({ preventScroll: true });
    }
  }, [amountIssue, submitIssue]);

  // Category search filtering for "View All" modal
  const modalCategoriesList = filteredCategories.filter((c) => {
    if (!categorySearch.trim()) return true;
    return c.name.toLowerCase().includes(categorySearch.toLowerCase());
  });

  if (typeof document === 'undefined' || !document.body) return null;

  const selectedTags = tagsInput.split(',').map(tag => tag.trim()).filter(Boolean);
  const committedTags = selectedTags;
  const matchingTagSuggestions = suggestedTags.filter(tag => {
    const matchesDraft = !tagDraft || tag.toLocaleLowerCase().includes(tagDraft.toLocaleLowerCase());
    const alreadyCommitted = committedTags.some(current => current.toLocaleLowerCase() === tag.toLocaleLowerCase());
    return matchesDraft && !alreadyCommitted;
  });
  const commitTagDraft = (draft = tagDraft) => {
    const nextTag = draft.trim();
    if (!nextTag) {
      setTagDraft('');
      return;
    }
    if (!committedTags.some(current => current.toLocaleLowerCase() === nextTag.toLocaleLowerCase())) {
      updateEntry({ tagsInput: [...committedTags, nextTag].join(', ') });
    }
    setTagDraft('');
  };
  const handleTagInputChange = (value: string) => {
    setSubmitIssue('');
    const parts = value.split(',');
    if (parts.length === 1) {
      setTagDraft(value);
      return;
    }
    const incoming = parts.slice(0, -1).map(part => part.trim()).filter(Boolean);
    const merged = [...committedTags, ...incoming].filter((tag, index, tags) =>
      tags.findIndex(current => current.toLocaleLowerCase() === tag.toLocaleLowerCase()) === index
    );
    updateEntry({ tagsInput: merged.join(', ') });
    setTagDraft(parts.at(-1)?.trim() ?? '');
  };
  const selectSuggestedTag = (tag: string) => {
    if (committedTags.some(current => current.toLocaleLowerCase() === tag.toLocaleLowerCase())) return;
    updateEntry({ tagsInput: [...committedTags, tag].join(', ') });
    setTagDraft('');
  };
  const removeTag = (tag: string) => {
    updateEntry({ tagsInput: committedTags.filter(current => current.toLocaleLowerCase() !== tag.toLocaleLowerCase()).join(', ') });
  };
  const accountCard = (side: 'from' | 'to', label: string, disabled: boolean) => {
    const account = side === 'from' ? selectedFromAccount : selectedToAccount;
    return (
      <SelectionCard
        label={label}
        value={account?.name ?? 'Select account'}
        icon={account && <AccountAvatar account={account} size="sm" />}
        disabled={disabled}
        onClick={() => {
          keyboardManager.dismissKeyboard();
          setAllAccountsTarget(side);
        }}
      />
    );
  };

  return createPortal(
    <>
      <div role="dialog" aria-modal="true" aria-label={initialTransaction ? 'Edit Transaction' : 'Record Transaction'}
        className="fixed inset-0 z-[250] bg-white dark:bg-slate-950 overflow-hidden isolate overscroll-contain font-sans">
        <div aria-hidden={hasNestedPicker || undefined}
          ref={element => { if (element) element.inert = hasNestedPicker; }}
          className="absolute inset-0 flex flex-col overflow-hidden keyboard-aware-screen">
        {/* Fullscreen Sticky Header */}
        <div className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shrink-0 pt-safe py-1 transaction-safe-width">
          <div className="max-w-3xl mx-auto w-full flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={handleClose}
                className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors shrink-0"
                aria-label="Close transaction"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                  {initialTransaction ? 'Edit Transaction' : 'Record Transaction'}
                </h2>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {initialTransaction && (
                isGroupExpenseLinked || isInvestmentLinked ? (
                  <button
                    type="button"
                    onClick={() =>
                      showToast(
                        isInvestmentLinked ? 'Delete this linked posting in Investments.' : 'Delete this linked posting in Split Expenses.',
                        'error'
                      )
                    }
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center text-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 rounded-xl cursor-not-allowed"
                    title={isInvestmentLinked ? 'Delete in Investments' : 'Delete in Split Expenses'}
                    aria-label={isInvestmentLinked ? 'Locked investment posting' : 'Locked group posting'}
                  >
                    <Lock className="w-5 h-5" />
                  </button>
                ) : confirmDelete ? (
                  <div className="flex items-center gap-1.5 animate-in fade-in duration-150 bg-rose-50 dark:bg-rose-950/60 px-2 py-1 rounded-xl border border-rose-200 dark:border-rose-900">
                    <span className="text-[11px] font-bold text-rose-600 px-1">Delete?</span>
                    <button
                      type="button"
                      onClick={handleDelete}
                      className="min-h-11 px-3 py-1 bg-rose-700 hover:bg-rose-600 text-white font-bold rounded-lg text-xs active:scale-95 transition-all shadow-xs cursor-pointer"
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="min-h-11 px-2.5 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      No
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center text-rose-500 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl transition-colors cursor-pointer"
                    title="Delete Entry"
                    aria-label="Delete Entry"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                )
              )}
            </div>
          </div>
        </div>

        <form
          id="transaction-form"
          onSubmit={handleSubmit}
          className="flex flex-col flex-1 min-h-0 overflow-hidden w-full relative"
        >
          {/* Scrollable form body */}
          <div className="flex-1 overflow-y-auto overscroll-contain keyboard-aware-scroll transaction-safe-width py-1.5">
            <div className="max-w-3xl mx-auto w-full space-y-2 pb-2">
              {isGroupExpenseLinked && initialTransaction && (
                <div className="p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 space-y-2.5 text-xs text-indigo-800 dark:text-indigo-200">
                  <div className="flex items-start gap-2.5">
                    <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                    <div className="space-y-1 flex-1">
                      <p>
                        <strong>{isDeletedLinkedGroup ? 'Linked to Deleted Group:' : 'Linked to Active Group Split:'}</strong>{' '}
                        {isDeletedLinkedGroup
                          ? 'Financial fields stay locked while linked. Unlink this entry to manage it locally.'
                          : 'Manage the financial details of this entry in Split Expenses.'}
                      </p>
                      {isDeletedLinkedGroup && (
                        <button
                          type="button"
                          disabled={isUnlinking}
                          onClick={async () => {
                            setIsUnlinking(true);
                            try {
                              await unlinkTransactionFromDeletedGroup(initialTransaction.id);
                            } finally {
                              setIsUnlinking(false);
                            }
                          }}
                          className="mt-1.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs cursor-pointer transition-colors disabled:opacity-50"
                        >
                          <Unlink className="w-3.5 h-3.5" />
                          <span>{isUnlinking ? 'Unlinking...' : 'Unlink from Deleted Group'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {(isInvestmentLinked || isManagedPosting || debtEdit) && (
                <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {isInvestmentLinked || isManagedPosting ? policy.reason : debtEdit?.reason ?? 'The contact, direction and repayment classification stay the same.'}
                </p>
              )}

              {(initialTransaction?.tags?.includes('SharedSettlementDiffers') || initialTransaction?.tags?.includes('SharedExpenseDiffers')) && (
                <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    The linked group {initialTransaction.tags.includes('SharedExpenseDiffers') ? 'expense' : 'settlement'} differs from this personal payment. The bank or cash amount shown here is the amount recorded on this device.
                  </p>
                </div>
              )}

              {/* Type selector tabs */}
              <div
                data-tour="tx-type-tabs"
                className={`grid grid-cols-3 gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-2xl ${typeLocked ? 'opacity-60' : ''}`}
              >
                <button
                  type="button"
                  disabled={typeLocked}
                  aria-pressed={type === 'expense'}
                  onClick={() => selectType('expense')}
                  className={`min-h-[44px] py-2.5 text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    type === 'expense'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <ArrowUpRight className="w-4 h-4" />
                  <span>Expense</span>
                </button>

                <button
                  type="button"
                  disabled={typeLocked}
                  aria-pressed={type === 'income'}
                  onClick={() => selectType('income')}
                  className={`min-h-[44px] py-2.5 text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    type === 'income'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <ArrowDownRight className="w-4 h-4" />
                  <span>Income</span>
                </button>

                <button
                  type="button"
                  disabled={typeLocked}
                  aria-pressed={type === 'transfer'}
                  onClick={() => selectType('transfer')}
                  className={`min-h-[44px] py-2.5 text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    type === 'transfer'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <ArrowLeftRight className="w-4 h-4" />
                  <span>Transfer</span>
                </button>
              </div>

              <div role="group" className="transaction-paired-fields" aria-label="Transaction date and time">
                <button type="button" disabled={amountDateLocked}
                  aria-label={calendarDate ? `Choose transaction date, ${formattedDateDisplay}` : 'Choose transaction date'}
                  aria-haspopup="dialog"
                  onClick={() => {
                    keyboardManager.dismissKeyboard();
                    setIsDatePickerOpen(true);
                  }}
                  className={dateTimeClass}>
                  <Calendar aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>{formattedDateDisplay}</span>
                </button>
                <button type="button" disabled={metadataLocked}
                  aria-label={time ? `Choose transaction time, ${time}` : 'Choose transaction time'}
                  aria-haspopup="dialog"
                  onClick={() => {
                    keyboardManager.dismissKeyboard();
                    setIsTimePickerOpen(true);
                  }}
                  className={dateTimeClass}>
                  <Clock aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>{time || 'Select time'}</span>
                </button>
              </div>

              {/* Amount Card with Quick Amount Chips */}
              <div data-tour="tx-amount-input" className={`space-y-1 ${amountDateLocked ? 'opacity-60' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="transaction-amount" className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                    Amount
                  </label>
                  <div className="flex min-w-11 items-center justify-end">
                    <button
                      type="button"
                      disabled={amountDateLocked || isNaN(parsedAmtNum) || parsedAmtNum <= 0}
                      onClick={() => updateEntry({ amount: '' })}
                      className={`min-h-10 min-w-11 px-1.5 text-xs font-bold text-slate-600 transition-colors dark:text-slate-300 ${
                        !isNaN(parsedAmtNum) && parsedAmtNum > 0 ? 'cursor-pointer hover:text-rose-600' : 'invisible pointer-events-none'
                      }`}
                      aria-hidden={isNaN(parsedAmtNum) || parsedAmtNum <= 0}
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-black text-slate-400 select-none">
                    ₹
                  </span>
                  <input
                    type="text"
                    id="transaction-amount"
                    ref={amountInputRef}
                    inputMode="decimal"
                    aria-required={!amountDateLocked}
                    disabled={amountDateLocked}
                    readOnly={amountDateLocked}
                    value={amount}
                    onChange={(e) => {
                      if (amountDateLocked) return;
                      const value = e.target.value;
                      // Typing across an existing grouping comma can temporarily leave it out of position.
                      const isPaste = (e.nativeEvent as InputEvent | undefined)?.inputType === 'insertFromPaste';
                      const amountText = !isPaste && isAmountText(amount) && amount.includes(',') ? value.replace(/,/g, '') : value;
                      updateEntry({ amount: isAmountText(amountText) ? formatIndianNumberInput(amountText) : value });
                    }}
                    placeholder="0.00"
                    aria-invalid={Boolean(amountIssue)}
                    aria-describedby={amountIssue ? 'transaction-amount-error' : undefined}
                    className={`w-full min-h-[60px] border pl-10 pr-4 py-2 rounded-2xl text-3xl sm:text-4xl font-black tabular-nums tracking-tight text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                      amountIssue
                        ? 'border-rose-500 bg-rose-50 dark:border-rose-400 dark:bg-rose-950/30 focus:ring-rose-500'
                        : 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900'
                    }`}
                  />
                </div>

                {amountIssue && (
                  <p id="transaction-amount-error" role="alert" className="flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold leading-snug text-rose-700 dark:bg-rose-950/30 dark:text-rose-300">
                    <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                    <span>{amountIssue}</span>
                  </p>
                )}

                {/* Quick Amount Helper Chips */}
                <div className="grid grid-cols-3 min-[360px]:grid-cols-6 gap-1 w-full">
                  {[100, 200, 500, 1000, 2000, 5000].map((chipVal) => (
                    <button
                      key={chipVal}
                      type="button"
                      disabled={amountDateLocked}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => {
                        if (amountDateLocked) return;
                        if (amount.trim() === '') {
                          updateEntry({ amount: String(chipVal) });
                          return;
                        }
                        if (!Number.isFinite(parsedAmtNum)) {
                          reject(invalidTransactionAmount);
                          return;
                        }
                        const nextPaise = Math.round(parsedAmtNum * 100) + chipVal * 100;
                        if (!Number.isSafeInteger(nextPaise)) {
                          reject(invalidTransactionAmount);
                          return;
                        }
                        updateEntry({ amount: formatIndianNumberInput(nextPaise / 100) });
                      }}
                      className="min-h-10 min-w-0 w-full px-1 py-1 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-900 dark:hover:bg-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer transition-colors active:scale-95 border border-slate-200 dark:border-slate-700 whitespace-nowrap"
                    >
                      +{chipVal >= 1000 ? `${chipVal / 1000}k` : chipVal}
                    </button>
                  ))}
                </div>

              </div>

              <div data-tour="tx-account-category" className="transaction-paired-fields">
                {accountCard('from', type === 'transfer' ? 'From account' : type === 'income' ? 'Receive into' : 'Pay from',
                  financialFieldsLocked || saveDisabled || !!(debtEdit && debtEdit.fundingSide !== 'from'))}
                {type === 'transfer' ? (
                  accountCard('to', 'To account', financialFieldsLocked || saveDisabled || !!(debtEdit && debtEdit.fundingSide !== 'to'))
                ) : (
                  <SelectionCard label="Category" value={selectedCategory?.name ?? 'Select category'}
                    icon={<span className="grid size-8 place-items-center rounded-lg text-white" style={{ backgroundColor: selectedCategory?.color ?? '#047857' }}>
                      <IconRenderer name={selectedCategory?.icon || 'Tag'} className="size-4" />
                    </span>}
                    disabled={financialFieldsLocked || saveDisabled}
                    onClick={() => {
                      keyboardManager.dismissKeyboard();
                      setCategorySearch('');
                      setIsAllCategoriesOpen(true);
                    }}
                  />
                )}
              </div>

              {/* Note / Description */}
              <div className="space-y-1">
                <label htmlFor="transaction-note" className="block text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Note
                </label>
                <input
                  type="text"
                  id="transaction-note"
                  value={note}
                  onChange={(e) => updateEntry({ note: e.target.value })}
                  placeholder="e.g. Swiggy dinner, D-Mart monthly rations"
                  className="w-full min-h-[44px] px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* Tags: inline search/write input with matching suggestions */}
              {!metadataLocked && <div className="space-y-1">
                <div className="flex min-h-11 w-full flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 dark:border-slate-700 dark:bg-slate-800/80">
                  <Tag aria-hidden="true" className="size-4 shrink-0" />
                  <label htmlFor="transaction-tags" className="shrink-0 text-sm font-semibold text-slate-700 dark:text-slate-200">Tags</label>
                  {selectedTags.map(tag => (
                    <span key={`selected-tag-${tag}`} className="inline-flex min-h-7 max-w-full items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                      <span className="max-w-[9rem] truncate">{tag}</span>
                      <button
                        type="button"
                        onClick={() => removeTag(tag)}
                        aria-label={`Remove tag ${tag}`}
                        className="grid size-4 shrink-0 place-items-center rounded-full text-emerald-700 hover:bg-emerald-200 dark:text-emerald-300 dark:hover:bg-emerald-800"
                      >
                        <X aria-hidden="true" className="size-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    id="transaction-tags"
                    aria-label="Tags, search or write"
                    value={tagDraft}
                    onChange={(e) => handleTagInputChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ',') {
                        e.preventDefault();
                        commitTagDraft();
                      }
                    }}
                    placeholder="Search or write a tag"
                    className="min-w-[8rem] flex-1 bg-transparent py-1 text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-white"
                  />
                </div>
                {matchingTagSuggestions.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Suggested tags">
                  {matchingTagSuggestions.map((tag) => (
                    <button
                      key={`suggested-${tag}`}
                      type="button"
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => selectSuggestedTag(tag)}
                      className={`min-h-8 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                        selectedTags.includes(tag)
                          ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {selectedTags.includes(tag) ? `✓ ${tag}` : `+${tag}`}
                    </button>
                  ))}
                </div>}
              </div>}
            </div>
          </div>

          {/* Docked Bottom Bar - Sticks cleanly above soft keyboard or bottom safe area */}
          <div className="shrink-0 transaction-safe-width pt-2 modal-bottom-actions bg-white dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 z-20">
            {submitIssue && !amountIssue && (
              <p ref={submitErrorRef} id="transaction-submit-error" role="alert" tabIndex={-1} aria-live="assertive" className="mx-auto mb-2 max-w-3xl text-sm text-rose-700 outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:text-rose-300">{submitIssue}</p>
            )}
            <div className="max-w-3xl mx-auto flex w-full items-center gap-2">
              <button
                type="button"
                onClick={handleClose}
                className="min-h-[48px] shrink-0 rounded-xl px-4 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saveDisabled}
                data-tour="tx-save-button"
                aria-describedby={submitIssue && !amountIssue ? 'transaction-submit-error' : undefined}
                className="min-h-[48px] flex-1 py-2.5 px-5 bg-emerald-600 hover:bg-emerald-500 active:scale-98 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-emerald-700/30 flex items-center justify-center gap-2 cursor-pointer transition-all disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Check className="w-4 h-4 stroke-[3]" />
                <span>{debtEdit ? 'Save Changes' : initialTransaction ? 'Update Transaction' : 'Save Transaction'}</span>
              </button>
            </div>
          </div>
        </form>
        </div>
      </div>

      {/* Dedicated Full-Screen Grouped Account Selection View */}
      <AccountSelectFullScreenModal
        isOpen={allAccountsTarget !== null}
        onClose={() => setAllAccountsTarget(null)}
        onSelect={(acc) => {
          updateEntry(allAccountsTarget === 'from' ? { fromAccountId: acc.id } : { toAccountId: acc.id });
          setAllAccountsTarget(null);
        }}
        selectedAccountId={allAccountsTarget === 'from' ? fromAccountId : toAccountId}
        excludeAccountId={allAccountsTarget === 'to' ? fromAccountId : undefined}
        title={allAccountsTarget === 'to' ? 'Select destination account' : type === 'income' ? 'Select receiving account' : 'Select payment account'}
        accounts={debtEdit ? accounts.filter(isDebtFundingAccount) :
          isCardPayment && allAccountsTarget === 'to' ? eligibleAccounts.filter(account => account.type === 'credit') : eligibleAccounts}
        subtitle={debtEdit ? 'Choose an active bank or cash account' : 'Grouped by Bank Accounts, Credit Cards, and Wallets'}
      />

      {/* FULL-SCREEN Category Selection (Accommodates up to 16 items with compact icons and labels) */}
      {isAllCategoriesOpen && createPortal(
        <div role="dialog" aria-modal="true" aria-label="Select category" className="fixed inset-0 z-[300] bg-white dark:bg-slate-950 overflow-hidden overscroll-contain">
          <div className="absolute inset-0 flex flex-col overflow-hidden keyboard-aware-screen transaction-safe-width">
          {/* Top Bar with Back action */}
          <div className="flex items-center justify-between px-4 sm:px-6 pb-3.5 modal-header-safe border-b border-slate-100 dark:border-slate-800 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={closeCategoryPicker}
                className="min-w-[44px] min-h-[44px] -ml-2 flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                title="Back to Entry"
                aria-label="Back to Entry"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <span className="truncate">Select {type === 'expense' ? 'Expense' : 'Income'} Category</span>
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 shrink-0">
                    {filteredCategories.length}
                  </span>
                </h3>
              </div>
            </div>
          </div>

          <div className="overflow-y-auto flex-1 keyboard-aware-scroll overscroll-contain modal-footer-safe">
          <div className="sticky top-0 z-10 py-2 bg-white dark:bg-slate-950">
            <div className="relative max-w-3xl mx-auto">
              <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                aria-label="Search categories"
                placeholder="Search category name..."
                value={categorySearch}
                onChange={(e) => setCategorySearch(e.target.value)}
                className="w-full min-h-[44px] pl-10 pr-3.5 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-white focus:outline-hidden focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Categories Grid: 3-6 columns */}
          <div className="py-2">
            <div className="grid grid-cols-2 min-[400px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5 sm:gap-3 max-w-3xl mx-auto">
              {modalCategoriesList.map((cat) => {
                const isSelected = cat.id === categoryId;

                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      updateEntry({ categoryId: cat.id });
                      closeCategoryPicker();
                    }}
                    className={`min-h-[96px] p-2.5 sm:p-3 rounded-2xl border flex flex-col items-center justify-center text-center transition-all cursor-pointer relative overflow-hidden active:scale-95 ${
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
                      <IconRenderer name={cat.icon} className="w-4 h-4" />
                    </div>
                    <span className="text-[11px] font-bold line-clamp-2 w-full px-0.5 leading-tight block whitespace-normal">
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
        </div>,
        document.body
      )}

      {/* Material 3 Date Picker Dialog */}
      <MaterialDatePickerDialog
        isOpen={isDatePickerOpen}
        onClose={() => setIsDatePickerOpen(false)}
        initialDate={date}
        showYesterday
        onSelect={dateObj => updateEntry({ date: toInputDate(dateObj) })}
      />

      {/* Material 3 Time Picker Dialog */}
      <MaterialTimePickerDialog
        isOpen={isTimePickerOpen}
        onClose={() => setIsTimePickerOpen(false)}
        initialTime={time}
        showRecentTime
        onSelect={timeStr => updateEntry({ time: timeStr })}
      />
    </>,
    document.body
  );
};
