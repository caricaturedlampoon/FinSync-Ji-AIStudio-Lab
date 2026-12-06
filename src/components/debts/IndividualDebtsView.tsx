import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useAppData, useAppNav, useAppActions } from '../../context/AppContext';
import { useOptionalGroupExpenseContext } from '../../context/GroupExpenseContext';
import { Debt, Transaction } from '../../types';
import {
  formatPaiseINR,
  paiseToRupees,
  type GroupMember,
  type SettlementRecord,
} from '../../types/groupExpense';
import {
  formatINR,
  formatDate,
  toInputDate,
  SYSTEM_DEBT_ACCOUNT_ID,
} from '../../utils/formatters';
import { generateConsolidatedDebtsReportHTML, generateContactStatementHTML } from '../../utils/debtsReportEngine';
import { CustomTransactionShareModal } from './CustomTransactionShareModal';
import { CanonicalGroupSettlementModal } from './CanonicalGroupSettlementModal';
import { SettlementBankLinkModal } from './SettlementBankLinkModal';
import { NonCashReviewModal } from './NonCashReviewModal';
import { AccountSelectFullScreenModal } from '../common/AccountSelectFullScreenModal';
import { AccountAvatar } from '../common/AccountAvatar';
import { MaterialDatePickerDialog, formatToM3Date } from '../common/MaterialDatePickerDialog';
import { useRegisterOverlay, useRegisterSubscreen } from '../../navigation/NavigationContext';
import {
  findDuplicateUidContactGroups,
  findContactMatches,
  findDuplicateContactPairs,
  isContactPickerSupported,
  pickPhoneContacts,
  type DuplicateUidContactGroup,
} from '../../utils/contactManager';
import { useUnifiedDebtLedger } from '../../hooks/useUnifiedDebtLedger';
import { groupPostingKey } from '../../utils/groupAccountingProjection';
import { normalizeIndianMobile } from '../../utils/phoneUtils';
import { sortByDateAmount, inDateRange, timelineToDateRange, type TimelineFilter } from '../../utils/transactionList';
import { getIndividualDebtEditEligibility } from '../../utils/individualDebtEdit';
import { TransactionHistoryControls } from '../common/TransactionHistoryControls';
import { SortOptionsDialog } from '../common/SortOptionsDialog';
import {
  X,
  Plus,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  User,
  Users,
  Calendar,
  Clock,
  Landmark,
  FileText,
  Edit2,
  Trash2,
  HelpCircle,
  Coins,
  ArrowLeft,
  Share2,
  Printer,
  Search,
  Archive,
  MoreVertical,
  Lock,
  BookUser,
  GitMerge,
  ShieldCheck,
  Link2,
  AlertTriangle,
  ArrowUpDown,
  ArrowUp,
} from 'lucide-react';

export type DebtScreen = 'dashboard' | 'add_contact' | 'contact_detail' | 'add_record';

export interface IndividualDebtsViewProps {
  isModal?: boolean;
  onClose?: () => void;
}

export const IndividualDebtsView: React.FC<IndividualDebtsViewProps> = ({
  isModal = false,
  onClose,
}) => {
  const keyboardFormId = React.useId();
  const { debts, transactions, accounts, holdings, groupExpenses, userProfile, groupSettlementLinks } = useAppData();
  const groupCtx = useOptionalGroupExpenseContext();
  const { selectedDebtId } = useAppNav();
  const {
    setSelectedDebtId,
    addDebtContact,
    mergeDuplicateDebtContacts,
    updateDebt,
    deleteDebt,
    recordDebtTransaction,
    updateDebtTransaction,
    deleteDebtRecord,
    isGroupExpenseLinkedTransaction,
    openHtmlReportViewer,
    showToast,
    setActiveTab,
    archiveDebtContact,
    unarchiveDebtContact,
  } = useAppActions();

  const [currentScreen, setCurrentScreen] = useState<DebtScreen>('dashboard');
  const [activeContactId, setActiveContactId] = useState<string | null>(null);
  const [mergeModalGroup, setMergeModalGroup] = useState<DuplicateUidContactGroup | null>(null);
  const [mergeTargetDebtId, setMergeTargetDebtId] = useState<string>('');
  const [duplicateFinderOpen, setDuplicateFinderOpen] = useState(false);
  const [separateContactPairs, setSeparateContactPairs] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('finsync:separate-contact-pairs') || '[]'); } catch { return []; }
  });
  const [contactEmail, setContactEmail] = useState('');
  const [contactSource, setContactSource] = useState<'manual' | 'phone_import'>('manual');
  const [phoneContactId, setPhoneContactId] = useState('');
  const [createDifferentPerson, setCreateDifferentPerson] = useState(false);
  const [groupSettleTarget, setGroupSettleTarget] = useState<{
    groupId: string;
    groupName: string;
    members: GroupMember[];
    selfMemberId: string;
    payerMemberId: string;
    receiverMemberId: string;
    initialAmountRupees: string;
  } | null>(null);
  const [groupLinkTarget, setGroupLinkTarget] = useState<{
    groupId: string;
    groupName: string;
    members: GroupMember[];
    selfMemberId: string;
    settlement: SettlementRecord;
  } | null>(null);

  const [nonCashReviewTarget, setNonCashReviewTarget] = useState<{
    groupId: string;
    groupName: string;
    members: GroupMember[];
    selfMemberId: string;
    settlement: SettlementRecord;
  } | null>(null);

  // Ensure body scroll is restored when IndividualDebtsView (in modal mode) unmounts
  useEffect(() => {
    if (!isModal) return;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
      document.documentElement.style.overflow = '';
    };
  }, [isModal]);
  const [contactViewMode, setContactViewMode] = useState<'active' | 'archived'>('active');


  const [dashboardFilter, setDashboardFilter] = useState<'all' | 'lending' | 'borrowing'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [contactSort, setContactSort] = useState<'name-asc' | 'name-desc' | 'receivable' | 'payable' | 'absolute' | 'recent'>(() => {
    try { return (localStorage.getItem(`finsync:debt-contact-sort:${userProfile?.uid || 'local'}`) as any) || 'name-asc'; } catch { return 'name-asc'; }
  });
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [isContactMenuOpen, setIsContactMenuOpen] = useState(false);
  const [isContactSortOpen, setIsContactSortOpen] = useState(false);

  // Add Debt Contact Form state
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactDueDate, setContactDueDate] = useState('');
  const [contactNotes, setContactNotes] = useState('');
  const [activeDatePicker, setActiveDatePicker] = useState<{
    target: 'contact' | 'edit_contact' | 'record';
    title: string;
  } | null>(null);

  // Detail View Filter Tabs ('all' | 'paid' | 'received' | 'adjustments')
  const [detailFilter, setDetailFilter] = useState<'all' | 'paid' | 'received' | 'adjustments'>('all');
  const [detailSort, setDetailSort] = useState<'newest' | 'oldest' | 'highest' | 'lowest'>(() => {
    try { return (localStorage.getItem(`finsync:debt-history-sort:${userProfile?.uid || 'local'}:${selectedDebtId || 'none'}`) as any) || 'newest'; } catch { return 'newest'; }
  });
  const [detailSearch, setDetailSearch] = useState('');
  const [detailKind, setDetailKind] = useState<'all' | 'individual' | 'group' | 'settlement'>('all');
  const [detailTimeline, setDetailTimeline] = useState<TimelineFilter>('all');
  const [detailFrom, setDetailFrom] = useState('');
  const [detailTo, setDetailTo] = useState('');
  const [isEditingContact, setIsEditingContact] = useState(false);
  const [editNameVal, setEditNameVal] = useState('');
  const [editPhoneVal, setEditPhoneVal] = useState('');
  const [editDueDateVal, setEditDueDateVal] = useState('');
  const [editNotesVal, setEditNotesVal] = useState('');
  const [confirmDeleteContact, setConfirmDeleteContact] = useState(false);
  const [selectedDebtTxForAction, setSelectedDebtTxForAction] = useState<Transaction | null>(null);
  const [editingDebtTx, setEditingDebtTx] = useState<Transaction | null>(null);
  const [editTxAmount, setEditTxAmount] = useState('');
  const [editTxDate, setEditTxDate] = useState('');
  const [editTxNote, setEditTxNote] = useState('');
  const [editTxAccount, setEditTxAccount] = useState('');
  const [confirmDeleteRecord, setConfirmDeleteRecord] = useState(false);
  const [showDebtScrollTop, setShowDebtScrollTop] = useState(false);
  const [isSubmittingRecord, setIsSubmittingRecord] = useState(false);

  const [customShareState, setCustomShareState] = useState<{
    isOpen: boolean;
    debt: Debt | null;
    transaction?: Transaction | null;
  }>({ isOpen: false, debt: null, transaction: null });

  // Add Record Form state
  const [recordType, setRecordType] = useState<'paid' | 'received' | 'adjustment'>('paid');
  const [recordDate, setRecordDate] = useState(toInputDate(new Date()));
  const [recordTime, setRecordTime] = useState(() => {
    const d = new Date();
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  });
  const [recordAmount, setRecordAmount] = useState('');
  const [recordNote, setRecordNote] = useState('');
  const [isRecordAccountPickerOpen, setIsRecordAccountPickerOpen] = useState(false);

  const eligibleAccounts = useMemo(() => {
    return accounts.filter((a) => !a.isArchived && !a.isSystemDebtAccount && a.type !== 'debt');
  }, [accounts]);

  const editEligibleAccounts = useMemo(() => accounts.filter((a) =>
    !a.isArchived && !a.isLocked && !a.isSystemDebtAccount && a.type !== 'debt' &&
    !a.isSystemLoanAccount && (a.type === 'bank' || a.type === 'cash')
  ), [accounts]);

  const [recordAccountId, setRecordAccountId] = useState(() => eligibleAccounts[0]?.id || '');

  const recordPickerAccounts = useMemo(() => {
    const base = editingDebtTx ? editEligibleAccounts : eligibleAccounts;
    const current = recordAccountId ? accounts.find((account) => account.id === recordAccountId) : undefined;
    return current && !base.some((account) => account.id === current.id) ? [...base, current] : base;
  }, [accounts, editEligibleAccounts, editingDebtTx, eligibleAccounts, recordAccountId]);

  useEffect(() => {
    if (!editingDebtTx && eligibleAccounts.length > 0 && !eligibleAccounts.some((a) => a.id === recordAccountId)) {
      setRecordAccountId(eligibleAccounts[0].id);
    }
  }, [eligibleAccounts, recordAccountId, editingDebtTx]);

  useEffect(() => {
    if (selectedDebtId) {
      setActiveContactId(selectedDebtId);
      setCurrentScreen('contact_detail');
    } else if (!isModal) {
      setActiveContactId(null);
      setCurrentScreen('dashboard');
    }
  }, [selectedDebtId, isModal]);

  useEffect(() => {
    setDetailSearch('');
    setDetailFrom('');
    setDetailTo('');
    setDetailKind('all');
    setDetailTimeline('all');
    try { setDetailSort((localStorage.getItem(`finsync:debt-history-sort:${userProfile?.uid || 'local'}:${activeContactId || selectedDebtId || 'none'}`) as any) || 'newest'); } catch { setDetailSort('newest'); }
  }, [activeContactId, selectedDebtId, userProfile?.uid]);
  useEffect(() => {
    try { localStorage.setItem(`finsync:debt-history-sort:${userProfile?.uid || 'local'}:${activeContactId || selectedDebtId || 'none'}`, detailSort); } catch { /* best effort */ }
  }, [detailSort, activeContactId, selectedDebtId, userProfile?.uid]);
  useEffect(() => {
    const onScroll = () => setShowDebtScrollTop(window.scrollY > 420);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Register nested subscreen & overlays with hardware Back button (parent -> child LIFO order)
  useRegisterSubscreen(
    currentScreen === 'contact_detail',
    'debt_contact_detail',
    'Contact Ledger',
    () => {
      setCurrentScreen('dashboard');
      setActiveContactId(null);
      setSelectedDebtId(null);
    }
  );
  useRegisterOverlay(
    currentScreen === 'add_contact',
    'debt_add_contact',
    'Add Debt Contact',
    () => setCurrentScreen('dashboard')
  );
  useRegisterOverlay(
    currentScreen === 'add_record',
    'debt_add_record',
    'Add Debt Record',
    () => {
      setEditingDebtTx(null);
      setCurrentScreen('contact_detail');
    }
  );
  useRegisterOverlay(
    isEditingContact,
    'debt_edit_contact',
    'Edit Contact',
    () => setIsEditingContact(false)
  );
  useRegisterOverlay(
    confirmDeleteContact,
    'debt_confirm_delete_contact',
    'Delete Contact',
    () => setConfirmDeleteContact(false)
  );
  useRegisterOverlay(
    Boolean(selectedDebtTxForAction),
    'debt_tx_action_sheet',
    'Debt Entry Action',
    () => {
      setSelectedDebtTxForAction(null);
      setConfirmDeleteRecord(false);
    }
  );
  useRegisterOverlay(
    confirmDeleteRecord,
    'debt_confirm_delete_record',
    'Delete Debt Record',
    () => setConfirmDeleteRecord(false)
  );
  useRegisterOverlay(
    Boolean(activeDatePicker),
    'debt_date_picker',
    activeDatePicker?.title || 'Select Date',
    () => setActiveDatePicker(null)
  );
  useRegisterOverlay(
    Boolean(mergeModalGroup),
    'debt_merge_duplicate_uid',
    'Merge Duplicate Contacts',
    () => setMergeModalGroup(null)
  );

  const currentAuthUid = groupCtx?.groupUser?.uid ?? 'user_me';
  const { inputs: derivedGroupInputs, contacts: contactsWithSummary, totalReceivable, totalPayable } = useUnifiedDebtLedger();
  const loadDerivedGroupInputs = () => groupCtx?.debtGroupInputs.refresh.current();
  const activeRow = contactsWithSummary.find(row => row.contact.id === activeContactId);
  const activeContact = activeRow?.contact;
  const activeContactSummary = activeRow?.summary;
  useEffect(() => {
    if (currentScreen === 'contact_detail' && activeContactId && !activeRow) {
      setCurrentScreen('dashboard');
      setActiveContactId(null);
      setSelectedDebtId(null);
    }
  }, [activeRow, activeContactId, currentScreen, setSelectedDebtId]);
  const activeContactGroupObligations = (activeRow?.obligations ?? []).map(({ overview, counterparty }) => ({
    overview, counterparty, relatedSettlements: overview.confirmedSettlements.filter(settlement =>
      (settlement.payerUID === overview.selfMemberId && settlement.receiverUID === counterparty.counterpartyMemberId) ||
      (settlement.receiverUID === overview.selfMemberId && settlement.payerUID === counterparty.counterpartyMemberId)),
  }));
  const membersByGroupId = useMemo(() => new Map(derivedGroupInputs.map(input => [input.group.id, input.members])), [derivedGroupInputs]);
  const duplicateUidGroups = useMemo(() => findDuplicateUidContactGroups(debts), [debts]);
  const duplicatePairs = useMemo(() => findDuplicateContactPairs(debts)
    .filter(pair => !separateContactPairs.includes(pair.key)), [debts, separateContactPairs]);
  const describeContact = (contact: Debt) => {
    const groups = (contact.groupMemberships ?? []).map(slot =>
      derivedGroupInputs.find(input => input.group.id === slot.groupId)?.group.name || slot.groupId);
    const balance = contactsWithSummary.find(row => row.contact.id === contact.id)?.summary.netBalance ?? 0;
    return [contact.phone, contact.email, groups.join(', '), formatINR(balance)].filter(Boolean).join(' · ');
  };
  const phonePickerSupported = useMemo(() => isContactPickerSupported(), []);
  const activeContactsCount = contactsWithSummary.filter(({ contact }) => !contact.isArchived).length;
  const archivedContactsCount = contactsWithSummary.length - activeContactsCount;
  const scopedContacts = useMemo(() => contactsWithSummary.filter(({ contact }) =>
    Boolean(contact.isArchived) === (contactViewMode === 'archived')), [contactsWithSummary, contactViewMode]);

  const filteredContacts = useMemo(() => {
    const filtered = scopedContacts.filter(({ contact, summary }) => {
      if (dashboardFilter === 'lending' && summary.status !== 'owes_you') return false;
      if (dashboardFilter === 'borrowing' && summary.status !== 'you_owe') return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        contact.personName.toLowerCase().includes(q) ||
        (contact.phone && contact.phone.toLowerCase().includes(q)) ||
        (contact.notes && contact.notes.toLowerCase().includes(q))
      );
    });
    return [...filtered].sort((a, b) => {
      if (contactSort === 'name-desc') return b.contact.personName.localeCompare(a.contact.personName);
      if (contactSort === 'receivable') return (b.summary.netBalance > 0 ? b.summary.netBalance : 0) - (a.summary.netBalance > 0 ? a.summary.netBalance : 0);
      if (contactSort === 'payable') return (a.summary.netBalance < 0 ? a.summary.netBalance : 0) - (b.summary.netBalance < 0 ? b.summary.netBalance : 0);
      if (contactSort === 'absolute') return Math.abs(b.summary.netBalance) - Math.abs(a.summary.netBalance);
      if (contactSort === 'recent') {
        const last = (row: typeof a) => Math.max(0, ...row.displayedTransactions.map(tx => Date.parse(`${tx.date}T${tx.time || '00:00'}`) || 0));
        return last(b) - last(a);
      }
      return a.contact.personName.localeCompare(b.contact.personName);
    });
  }, [scopedContacts, dashboardFilter, searchQuery, contactSort]);

  useEffect(() => { try { localStorage.setItem(`finsync:debt-contact-sort:${userProfile?.uid || 'local'}`, contactSort); } catch { /* best effort */ } }, [contactSort, userProfile?.uid]);

  const displayedContactTransactions = useMemo(() => {
    if (!activeRow) return [];
    const query = detailSearch.trim().toLowerCase();
    const detailRange = timelineToDateRange(detailTimeline, detailFrom, detailTo);
    const rows = activeRow.displayedTransactions.filter(tx => {
      const isAdjustment = tx.groupSettlementAdjustmentPaise !== undefined;
      const isGroup = isGroupExpenseLinkedTransaction(tx);
      const isSettlement = Boolean(tx.groupSettlementId || tx.debtActionType === 'settle' || isAdjustment);
      if (detailKind === 'individual' && (isGroup || isSettlement)) return false;
      if (detailKind === 'group' && !isGroup) return false;
      if (detailKind === 'settlement' && !isSettlement) return false;
      if (detailFilter === 'adjustments' && !isAdjustment) return false;
      if (detailFilter === 'paid' && !(tx.tags?.includes('Paid') || tx.tags?.includes('Lent'))) return false;
      if (detailFilter === 'received' && !(tx.tags?.includes('Received') || tx.tags?.includes('Borrowed'))) return false;
      if (!inDateRange(tx.date, detailRange)) return false;
      return !query || `${activeContact?.personName || ''} ${tx.note || ''} ${tx.fromAccountName || ''} ${tx.toAccountName || ''}`.toLowerCase().includes(query);
    });
    return sortByDateAmount(rows, detailSort);
  }, [activeRow, activeContact?.personName, detailSearch, detailKind, detailFilter, detailTimeline, detailFrom, detailTo, detailSort, isGroupExpenseLinkedTransaction]);

  const handleCloseAll = () => {
    setSelectedDebtId(null);
    setActiveContactId(null);
    setCurrentScreen('dashboard');
    setIsHelpOpen(false);
    setIsEditingContact(false);
    setConfirmDeleteContact(false);
    if (isModal && onClose) {
      onClose();
    } else {
      setActiveTab('home');
    }
  };

  const handleOpenAddContact = () => {
    setContactName('');
    setContactPhone('');
    setContactEmail('');
    setContactSource('manual');
    setPhoneContactId('');
    setCreateDifferentPerson(false);
    setContactDueDate('');
    setContactNotes('');
    setCurrentScreen('add_contact');
  };

  const handleImportFromPhoneContacts = async () => {
    try {
      const picked = await pickPhoneContacts({ multiple: false });
      const item = picked[0];
      if (!item) return;
      setContactName(item.name || '');
      setContactPhone(item.mobile || item.rawPhone || '');
      setContactEmail(item.email || '');
      setContactSource('phone_import');
      setPhoneContactId(item.contactId || '');
      showToast(`Loaded "${item.name}" from phone contacts`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Phone contact picker is unavailable on this device.', 'info');
    }
  };

  const handleAddContactSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactName.trim()) return;
    if (contactSuggestions.length > 0 && !createDifferentPerson) {
      showToast('Choose an existing contact or confirm this is a different person.', 'info');
      return;
    }

    const cleanPhone = contactPhone.trim();
    const normalizedPhone = normalizeIndianMobile(cleanPhone);
    if (cleanPhone && !normalizedPhone) {
      showToast('Enter a valid 10-digit Indian mobile number or leave Mobile blank.', 'error');
      return;
    }
    let newId: string;
    try {
      newId = addDebtContact({
        personName: contactName.trim(),
        phone: normalizedPhone || undefined,
        email: contactEmail.trim().toLowerCase() || undefined,
        contactSource,
        phoneContactId: phoneContactId || undefined,
        dueDate: contactDueDate || undefined,
        notes: contactNotes.trim() || undefined,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to add this contact.', 'error');
      return;
    }

    setActiveContactId(newId);
    setSelectedDebtId(newId);
    setCurrentScreen('contact_detail');
  };

  const contactSuggestions = useMemo(() => findContactMatches({ personName: contactName, phone: contactPhone,
    email: contactEmail, phoneContactId }, debts), [contactName, contactPhone, contactEmail, phoneContactId, debts]);

  const handleOpenAddRecord = () => {
    setEditingDebtTx(null);
    setRecordAmount('');
    setRecordDate(toInputDate(new Date()));
    const now = new Date();
    setRecordTime(now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }));
    setRecordNote('');
    setRecordType('paid');
    setCurrentScreen('add_record');
  };

  const editEligibility = useMemo(() => editingDebtTx
    ? getIndividualDebtEditEligibility({ accounts, debts, transactions, holdings, groupExpenses, groupSettlementLinks }, editingDebtTx.id)
    : null, [editingDebtTx, accounts, debts, transactions, holdings, groupExpenses, groupSettlementLinks]);
  const selectedEditEligibility = useMemo(() => selectedDebtTxForAction
    ? getIndividualDebtEditEligibility({ accounts, debts, transactions, holdings, groupExpenses, groupSettlementLinks }, selectedDebtTxForAction.id)
    : null, [selectedDebtTxForAction, accounts, debts, transactions, holdings, groupExpenses, groupSettlementLinks]);

  const handleOpenEditRecord = () => {
    const tx = selectedDebtTxForAction;
    if (!tx) return;
    const eligibility = getIndividualDebtEditEligibility({ accounts, debts, transactions, holdings, groupExpenses, groupSettlementLinks }, tx.id);
    if (!eligibility.eligible) {
      showToast(eligibility.reason || 'This entry cannot be edited.', 'error');
      return;
    }
    const received = eligibility.fundingSide === 'to';
    const personalAccountId = received ? tx.toAccountId : tx.fromAccountId;
    setEditingDebtTx(tx);
    setRecordType(received ? 'received' : 'paid');
    setRecordAmount(String(tx.amount));
    setRecordDate(tx.date);
    setRecordTime(tx.time || '');
    setRecordNote(tx.note || '');
    setRecordAccountId(personalAccountId || '');
    setSelectedDebtTxForAction(null);
    setCurrentScreen('add_record');
  };

  const handleRecordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRecord) return;
    const parsedAmt = parseFloat(recordAmount);
    if (!activeContactId || isNaN(parsedAmt) || parsedAmt <= 0) return;

    setIsSubmittingRecord(true);
    try {
      if (editingDebtTx) {
        const accepted = updateDebtTransaction(editingDebtTx.id, {
          amount: parsedAmt,
          date: recordDate,
          note: recordNote.trim() || undefined,
          accountId: recordAccountId || undefined,
        });
        if (!accepted) return;
        setEditingDebtTx(null);
        setCurrentScreen('contact_detail');
        return;
      }

      recordDebtTransaction({
        debtId: activeContactId,
        type: recordType,
        amount: parsedAmt,
        accountId: recordAccountId || undefined,
        date: recordDate,
        time: recordTime,
        note: recordNote.trim() || undefined,
      });
      setCurrentScreen('contact_detail');
    } finally {
      setIsSubmittingRecord(false);
    }
  };

  const handleSaveContactEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeContact || !editNameVal.trim()) return;

    updateDebt(activeContact.id, {
      personName: editNameVal.trim(),
      phone: editPhoneVal.trim() || undefined,
      dueDate: editDueDateVal || undefined,
      notes: editNotesVal.trim() || undefined,
    });

    setIsEditingContact(false);
    showToast('Contact updated successfully', 'success');
  };

  const handleDeleteContact = () => {
    if (!activeContact) return;
    if (!deleteDebt(activeContact.id)) return;
    setActiveContactId(null);
    setSelectedDebtId(null);
    setConfirmDeleteContact(false);
    setCurrentScreen('dashboard');
  };

  const handleDeleteRecord = () => {
    if (!selectedDebtTxForAction) return;
    if (isGroupExpenseLinkedTransaction(selectedDebtTxForAction)) {
      deleteDebtRecord(selectedDebtTxForAction.id);
      setConfirmDeleteRecord(false);
      return;
    }
    deleteDebtRecord(selectedDebtTxForAction.id);
    setSelectedDebtTxForAction(null);
    setConfirmDeleteRecord(false);
  };

  const handleOpenDebtsReport = () => {
    try {
      const html = generateConsolidatedDebtsReportHTML({
        debts,
        transactions,
        accounts,
        userProfileName: userProfile?.name || 'You',
      });
      openHtmlReportViewer({
        htmlContent: html,
        title: 'Consolidated Debts & Loans Audit Dossier',
        fileName: `debts-audit-report-${toInputDate(new Date())}.pdf`,
        badge: 'Debts & Receivables Audit',
        subtitle: 'Individual Debt balances and transactions',
        reportType: 'debts',
      });
    } catch (err) {
      console.error('Failed to generate debts report', err);
      showToast('Failed to generate debts report', 'error');
    }
  };

  const handleOpenContactStatement = (contact: Debt) => {
    try {
      const html = generateContactStatementHTML(
        contact,
        transactions,
        accounts,
        userProfile?.name || 'You'
      );
      const safeName = contact.personName.toLowerCase().replace(/[^a-z0-9]/g, '-');
      const dateStr = toInputDate(new Date()).replace(/-/g, '');
      openHtmlReportViewer({
        htmlContent: html,
        title: `Statement of Account - ${contact.personName}`,
        fileName: `statement-${safeName}-${dateStr}.pdf`,
        badge: 'Statement of Account',
        subtitle: `${contact.personName} · ${contact.phone || 'No phone'}`,
        reportType: 'debts',
      });
    } catch (err) {
      console.error('Failed to open contact statement', err);
      showToast('Failed to generate contact statement', 'error');
    }
  };

  // The add/edit record screens share the same full-screen keyboard contract as
  // the modal presentation. In the ledger tab they otherwise remain nested
  // below the sticky app header, so their dock can sit underneath the IME.
  const isKeyboardEditorScreen = isModal || currentScreen === 'add_contact' || currentScreen === 'add_record';
  const outerContainerClass = isKeyboardEditorScreen
    ? 'fixed inset-0 z-50 bg-white dark:bg-slate-900 flex flex-col h-screen w-screen overflow-hidden animate-in fade-in duration-150 keyboard-aware-screen'
    : 'w-full max-w-4xl mx-auto flex flex-col bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-xs overflow-hidden min-h-[calc(100vh-11rem)] relative mb-16';

  const innerContainerClass = isModal
    ? 'w-full max-w-4xl mx-auto flex-1 flex flex-col h-full overflow-hidden relative'
    : 'w-full flex-1 flex flex-col overflow-hidden relative';

  return (
    <div className={outerContainerClass}>
      <div className={innerContainerClass}>
        {currentScreen === 'dashboard' && (
          <div className="flex flex-col h-full">
            {/* Top Bar */}
            <div className={`flex items-center justify-between px-3 sm:px-5 ${isModal ? 'pb-3 pt-[calc(0.75rem+var(--safe-area-top,env(safe-area-inset-top,0px)))]' : 'py-3'} border-b border-slate-100 dark:border-slate-800 shrink-0 gap-2 bg-white dark:bg-slate-900 sticky top-0 z-10`}>
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={handleCloseAll}
                  className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0 transition-colors"
                  title={isModal ? 'Close' : 'Return to Home'}
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="flex items-center gap-2">
                  <Coins className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                    Individual Debts & Loans
                  </h2>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setDuplicateFinderOpen(value => !value)}
                  className={`p-2 rounded-xl transition-colors cursor-pointer ${duplicateFinderOpen ? 'text-indigo-600 bg-indigo-50 dark:text-indigo-300 dark:bg-indigo-950/40' : 'text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800'}`}
                  title="Find Duplicate Contacts"
                  aria-label="Find Duplicate Contacts"
                >
                  <GitMerge className="w-5 h-5" />
                  {duplicatePairs.length > 0 && <span className="sr-only">{duplicatePairs.length} possible duplicates</span>}
                </button>
                <button
                  type="button"
                  onClick={() => setIsHelpOpen(true)}
                  className="p-2 text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  title="Help & Ledger Logic"
                >
                  <HelpCircle className="w-5 h-5" />
                </button>
                {isModal && (
                  <button
                    type="button"
                    onClick={handleCloseAll}
                    className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    title="Close"
                  >
                    <X className="w-5 h-5" />
                  </button>
                )}
              </div>
            </div>

            {/* Dashboard Content */}
            <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-4 pb-[calc(6rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]">
              {(activeContactsCount > 0 || archivedContactsCount > 0) && (
                <div className="flex items-center gap-2 p-1 bg-slate-200/60 dark:bg-slate-800 rounded-xl text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setContactViewMode('active')}
                    className={`flex-1 py-1.5 rounded-lg transition-all cursor-pointer ${
                      contactViewMode === 'active'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs font-bold'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    Active ({activeContactsCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setContactViewMode('archived')}
                    className={`flex-1 py-1.5 rounded-lg transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                      contactViewMode === 'archived'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs font-bold'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>Archived ({archivedContactsCount})</span>
                  </button>
                </div>
              )}

              <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-2xl text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setDashboardFilter('all')}
                  className={`py-2 rounded-xl transition-all cursor-pointer ${
                    dashboardFilter === 'all'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                  }`}
                >
                  All ({scopedContacts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDashboardFilter('lending')}
                  className={`py-2 rounded-xl transition-all cursor-pointer ${
                    dashboardFilter === 'lending'
                      ? 'bg-emerald-600 text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400'
                  }`}
                >
                  Lending ({scopedContacts.filter((c) => c.summary.status === 'owes_you').length})
                </button>
                <button
                  type="button"
                  onClick={() => setDashboardFilter('borrowing')}
                  className={`py-2 rounded-xl transition-all cursor-pointer ${
                    dashboardFilter === 'borrowing'
                      ? 'bg-rose-600 text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-rose-600 dark:hover:text-rose-400'
                  }`}
                >
                  Borrowing ({scopedContacts.filter((c) => c.summary.status === 'you_owe').length})
                </button>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search contacts by name, phone or note..."
                  className="w-full pl-9 pr-8 py-2 bg-slate-100 dark:bg-slate-800/80 border border-transparent focus:border-emerald-500 rounded-xl text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 outline-none transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3.5">
                <div className="p-4 rounded-2xl bg-rose-50/60 dark:bg-rose-950/20 border border-rose-200/80 dark:border-rose-900/40 relative overflow-hidden">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400">
                      Total Payable
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-rose-500/10 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
                      <ArrowUpRight className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-lg sm:text-xl font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                    {formatINR(totalPayable)}
                  </div>
                  <span className="text-[10px] text-slate-400 block mt-0.5">You owe to others</span>
                </div>

                <div className="p-4 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/40 relative overflow-hidden">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Total Receivable
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                      <ArrowDownLeft className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-lg sm:text-xl font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {formatINR(totalReceivable)}
                  </div>
                  <span className="text-[10px] text-slate-400 block mt-0.5">Others owe you</span>
                </div>
              </div>

              {duplicateUidGroups.length > 0 && (
                <div className="p-3.5 rounded-2xl bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <GitMerge className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-indigo-950 dark:text-indigo-200">
                        {duplicateUidGroups.length} Duplicate Verified Account{duplicateUidGroups.length > 1 ? 's' : ''} Found
                      </p>
                      <p className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80">
                        Multiple contacts link to the same verified user UID ({duplicateUidGroups[0].contacts.map((c) => c.personName).join(' & ')}). Merge only with your approval.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const group = duplicateUidGroups[0];
                      setMergeTargetDebtId(group.contacts[0].id);
                      setMergeModalGroup(group);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shrink-0 cursor-pointer"
                  >
                    Review & Merge
                  </button>
                </div>
              )}

              {duplicateFinderOpen && <div className="space-y-2">
                {duplicatePairs.length === 0 && <p className="text-xs text-slate-500">No unresolved possible duplicates found.</p>}
                {duplicatePairs.map(pair => <div key={pair.key} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 text-xs space-y-1">
                  <p className="font-bold">{pair.first.personName} · {pair.second.personName}</p>
                  <p>Possible match: {pair.reasons.join(', ')}</p>
                  <p>{pair.first.phone || pair.first.email || 'No contact detail'} · {pair.second.phone || pair.second.email || 'No contact detail'}</p>
                  <p>Groups: {[...(pair.first.groupMemberships ?? []), ...(pair.second.groupMemberships ?? [])]
                    .map(slot => derivedGroupInputs.find(input => input.group.id === slot.groupId)?.group.name || slot.groupId).join(', ') || 'None'}</p>
                  <p>Balances: {formatINR(contactsWithSummary.find(row => row.contact.id === pair.first.id)?.summary.netBalance || 0)} ·
                    {formatINR(contactsWithSummary.find(row => row.contact.id === pair.second.id)?.summary.netBalance || 0)}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button type="button" onClick={() => {
                      setMergeModalGroup({ uid: pair.first.linkedUid || pair.second.linkedUid || '', contacts: [pair.first, pair.second] });
                      setMergeTargetDebtId(pair.first.id);
                    }} className="rounded-lg bg-indigo-600 text-white px-2 py-1">Review merge</button>
                    <button type="button" onClick={() => {
                      const next = [...separateContactPairs, pair.key];
                      setSeparateContactPairs(next);
                      localStorage.setItem('finsync:separate-contact-pairs', JSON.stringify(next));
                    }} className="rounded-lg border px-2 py-1">Keep separate</button>
                    <button type="button" onClick={() => setDuplicateFinderOpen(false)} className="rounded-lg border px-2 py-1">Skip</button>
                  </div>
                </div>)}
              </div>}

              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Contacts ({filteredContacts.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsContactSortOpen(true)}
                    className={`relative min-h-[40px] min-w-[40px] p-2.5 rounded-2xl border transition-colors cursor-pointer ${contactSort !== 'name-asc'
                      ? 'bg-purple-50 dark:bg-purple-950/40 border-purple-400 dark:border-purple-700 text-purple-700 dark:text-purple-300'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950/30'
                    }`}
                    aria-label="Sort contacts"
                    title="Sort contacts"
                  >
                    <ArrowUpDown className="w-4 h-4" />
                    {contactSort !== 'name-asc' && <span className="absolute -right-1 -top-1 w-2.5 h-2.5 rounded-full bg-purple-600" />}
                  </button>
                </div>

                {filteredContacts.length === 0 ? (
                  <div className="py-12 text-center space-y-2 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                    <User className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                    <p className="text-xs font-semibold text-slate-500">
                      {searchQuery ? 'No contacts match your search' : 'No debt contacts found'}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Tap the circular <strong className="text-emerald-600">+</strong> button below to add a contact.
                    </p>
                  </div>
                ) : (
                  filteredContacts.map(({ contact, summary, isPersonalContact, obligations }) => {
                    const isOwesYou = summary.status === 'owes_you';
                    const isYouOwe = summary.status === 'you_owe';

                    return (
                      <div
                        key={contact.id}
                        onClick={() => {
                          setActiveContactId(contact.id);
                          setSelectedDebtId(contact.id);
                          setCurrentScreen('contact_detail');
                        }}
                        className="p-3 sm:p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/40 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-slate-800 cursor-pointer transition-all flex items-center justify-between gap-2.5 sm:gap-3 group min-w-0 overflow-hidden active:scale-[0.99]"
                      >
                        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 overflow-hidden">
                          <div
                            className={`w-9 h-9 sm:w-10 sm:h-10 rounded-2xl flex items-center justify-center font-bold text-xs shrink-0 ${
                              isOwesYou
                                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                : isYouOwe
                                ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                : 'bg-slate-200 dark:bg-slate-700 text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {contact.personName.substring(0, 2).toUpperCase()}
                          </div>

                          <div className="min-w-0 flex-1 overflow-hidden">
                            <h4
                              className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors flex items-center gap-1.5"
                              title={contact.personName}
                            >
                              <span className="truncate">{contact.personName}</span>
                              {obligations.length > 0 && (
                                <span title={isPersonalContact ? 'Includes Group Expenses' : 'Group Expenses contact'} className="shrink-0 inline-flex">
                                  <Users className="w-3.5 h-3.5 text-indigo-500" />
                                </span>
                              )}
                            </h4>
                            <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] mt-0.5 truncate">
                              <span
                                className={`font-semibold shrink-0 ${
                                  isOwesYou
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : isYouOwe
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-slate-400'
                                }`}
                              >
                                {isOwesYou ? 'owes you' : isYouOwe ? 'you owe' : 'net zero'}
                              </span>
                              {contact.dueDate && (
                                <>
                                  <span className="text-slate-300 dark:text-slate-600 shrink-0">·</span>
                                  <span className="text-slate-400 truncate">Due {formatDate(contact.dueDate)}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 ml-2">
                          <div className="text-right">
                            <div
                              className={`text-xs sm:text-sm font-extrabold tabular-nums whitespace-nowrap ${
                                isOwesYou
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : isYouOwe
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-400'
                              }`}
                              title={formatINR(Math.abs(summary.netBalance))}
                            >
                              {formatINR(Math.abs(summary.netBalance))}
                            </div>
                            <span className="text-[10px] text-slate-400 whitespace-nowrap block">
                              {summary.transactions.length} record{summary.transactions.length !== 1 ? 's' : ''}
                            </span>
                          </div>
                          <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600 group-hover:text-emerald-500 group-hover:translate-x-0.5 transition-all shrink-0" />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Floating Action Button */}
              <div className="fixed sm:absolute bottom-[calc(6rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] right-5 z-20">
                <button
                  type="button"
                  onClick={handleOpenAddContact}
                  className="w-14 h-14 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center shadow-xl shadow-emerald-600/30 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                  title="Add Debt Contact"
                >
                  <Plus className="w-6 h-6 stroke-[2.5]" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* SCREEN 2: ADD CONTACT */}
        {currentScreen === 'add_contact' && (
          <div className="flex flex-col h-full bg-white dark:bg-slate-900 keyboard-aware-screen">
            <div className="flex items-center justify-between px-4 pb-3.5 pt-[calc(0.875rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] border-b border-slate-100 dark:border-slate-800 shrink-0 keyboard-form-heading">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setCurrentScreen('dashboard')}
                  className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Debt Contact</h3>
              </div>
            </div>

            <form id={keyboardFormId + '-debt-contact-add'} onSubmit={handleAddContactSubmit} className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4 keyboard-aware-scroll overscroll-contain">
              {phonePickerSupported ? (
                <button
                  type="button"
                  onClick={() => void handleImportFromPhoneContacts()}
                  className="w-full py-2.5 px-4 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center justify-center gap-2 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-colors cursor-pointer"
                >
                  <BookUser className="w-4 h-4" />
                  <span>Import from Phone Contacts</span>
                </button>
              ) : (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Phone Contact Picker is unavailable here — enter the contact name and optional mobile or email manually below.
                </p>
              )}


              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Contact Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={contactName}
                  onChange={(e) => { setContactName(e.target.value); setCreateDifferentPerson(false); }}
                  placeholder="e.g. Rahul Verma"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  10-Digit Mobile (Optional)
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  value={contactPhone}
                  onChange={(e) => { setContactPhone(e.target.value); setCreateDifferentPerson(false); }}
                  placeholder="e.g. 9876543210"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {contactSuggestions.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs dark:border-amber-800 dark:bg-amber-950/30">
                  <p className="font-bold text-amber-900 dark:text-amber-200">Possible existing contacts</p>
                  <p className="mt-1 text-amber-800 dark:text-amber-300">Check the details before choosing. Names and mobiles alone do not establish identity.</p>
                  <div className="mt-2 space-y-1">
                    {contactSuggestions.map(({ contact, reasons }) => (
                      <button key={contact.id} type="button" onClick={() => {
                        setActiveContactId(contact.id);
                        setSelectedDebtId(contact.id);
                        setCurrentScreen('contact_detail');
                      }} className="w-full rounded-lg bg-white p-2 text-left font-semibold text-slate-800 dark:bg-slate-900 dark:text-slate-100">
                        Use {contact.personName} · {describeContact(contact)} · {reasons.join(', ')}
                      </button>
                    ))}
                  </div>
                  <label className="mt-2 flex items-center gap-2 font-semibold">
                    <input type="checkbox" checked={createDifferentPerson} onChange={e => setCreateDifferentPerson(e.target.checked)} />
                    Create new contact — different person
                  </label>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Email (Optional)
                </label>
                <input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => { setContactEmail(e.target.value); setCreateDifferentPerson(false); }}
                  placeholder="e.g. rahul@gmail.com"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Target Due Date (Optional)
                </label>
                <button
                  type="button"
                  onClick={() => setActiveDatePicker({ target: 'contact', title: 'Target Due Date' })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white text-left flex items-center justify-between cursor-pointer"
                >
                  <span>{contactDueDate ? formatToM3Date(new Date(contactDueDate)) : 'Select due date'}</span>
                  <Calendar className="w-4 h-4 text-emerald-600" />
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Notes / Description (Optional)
                </label>
                <input
                  type="text"
                  value={contactNotes}
                  onChange={(e) => setContactNotes(e.target.value)}
                  placeholder="e.g. Flatmate, Office colleague"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

            </form>
            <div className="flex items-center justify-end gap-2 keyboard-form-actions modal-bottom-actions px-4 py-3 text-xs">
              <button
                type="button"
                onClick={() => setCurrentScreen('dashboard')}
                className="px-4 py-2.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit" form={keyboardFormId + '-debt-contact-add'}
                disabled={!contactName.trim()}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl shadow-md transition-all cursor-pointer"
              >
                Create Contact
              </button>
            </div>
          </div>
        )}

        {/* SCREEN 3: CONTACT DETAIL VIEW */}
        {currentScreen === 'contact_detail' && activeContact && activeContactSummary && (
          <div className="flex flex-col h-full bg-white dark:bg-slate-900 keyboard-aware-screen">
            <div className="flex items-center justify-between px-4 pb-3.5 pt-[calc(0.875rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] border-b border-slate-100 dark:border-slate-800 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setCurrentScreen('dashboard');
                    setActiveContactId(null);
                    setSelectedDebtId(null);
                  }}
                  className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                    {activeContact.personName}
                  </h3>
                  <p className="text-[11px] text-slate-400 truncate">
                    {activeContact.phone ? `${activeContact.phone} · ` : ''}
                    {activeRow?.transactionCount ?? 0} records
                  </p>
                </div>
              </div>

              {activeRow?.isPersonalContact && <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setCustomShareState({ isOpen: true, debt: activeContact })}
                  className="p-2 text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  title="Share Individual Debt Reminder"
                >
                  <Share2 className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenContactStatement(activeContact)}
                  className="p-2 text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  title="Print Individual Debt Statement"
                >
                  <Printer className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditNameVal(activeContact.personName);
                    setEditPhoneVal(activeContact.phone || '');
                    setEditDueDateVal(activeContact.dueDate || '');
                    setEditNotesVal(activeContact.notes || '');
                    setIsEditingContact(true);
                  }}
                  className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  title="Edit Contact"
                >
                  <Edit2 className="w-5 h-5" />
                </button>
              </div>}
            </div>

            {/* Contact Detail Body */}
            <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-4 pb-[calc(6rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]">
              {/* Summary Hero Card */}
              <div
                className={`p-5 rounded-3xl border shadow-sm relative overflow-hidden ${
                  activeContactSummary.netBalance > 0.001
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/40 text-emerald-900 dark:text-emerald-100'
                    : activeContactSummary.netBalance < -0.001
                    ? 'bg-rose-50/70 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900/40 text-rose-900 dark:text-rose-100'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold uppercase tracking-wider opacity-80">
                    {activeContactSummary.netBalance > 0.001
                      ? 'Combined Receivable (They owe you)'
                      : activeContactSummary.netBalance < -0.001
                      ? 'Combined Payable (You owe)'
                      : 'Combined Balance'}
                  </span>
                  {activeContact.dueDate && (
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-black/10 dark:bg-white/10">
                      Due: {formatDate(activeContact.dueDate)}
                    </span>
                  )}
                </div>

                <div className="text-2xl sm:text-3xl font-black tabular-nums tracking-tight">
                  {formatINR(Math.abs(activeContactSummary.netBalance))}
                </div>

                <div className="grid grid-cols-2 gap-3 mt-4 pt-3 border-t border-black/10 dark:border-white/10 text-xs">
                  <div>
                    <span className="opacity-75 block">Individual Debt</span>
                    <strong className="font-extrabold tabular-nums">{formatINR(activeRow?.individual.netBalance ?? 0)}</strong>
                  </div>
                  <div>
                    <span className="opacity-75 block">Group Expenses</span>
                    <strong className="font-extrabold tabular-nums">{formatPaiseINR(activeRow?.groupNetPaise ?? 0)}</strong>
                  </div>
                </div>

                {activeContact.notes && (
                  <p className="text-xs opacity-80 mt-2.5 pt-2 border-t border-black/10 dark:border-white/10 italic">
                    "{activeContact.notes}"
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 px-1">Transaction History</h4>
              <TransactionHistoryControls
                query={detailSearch}
                onQueryChange={setDetailSearch}
                filters={{ timeline: detailTimeline, from: detailFrom, to: detailTo, type: detailKind }}
                onFiltersChange={(next) => {
                  if (next.timeline !== undefined) setDetailTimeline(next.timeline);
                  if (next.from !== undefined) setDetailFrom(next.from);
                  if (next.to !== undefined) setDetailTo(next.to);
                  if (next.type !== undefined) setDetailKind(next.type as typeof detailKind);
                }}
                onReset={() => { setDetailSearch(''); setDetailFrom(''); setDetailTo(''); setDetailTimeline('all'); setDetailKind('all'); setDetailSort('newest'); }}
                typeOptions={[{ id: 'all', label: 'All Types' }, { id: 'individual', label: 'Individual Debt' }, { id: 'group', label: 'Group Expense' }, { id: 'settlement', label: 'Settlement' }]}
                sort={detailSort}
                onSortChange={setDetailSort}
                filteredCount={displayedContactTransactions.length}
                totalCount={activeRow?.displayedTransactions.length ?? 0}
              />
              {activeContactGroupObligations.length > 0 && (
                <div>
                  <div className="space-y-2.5">
                    {activeContactGroupObligations.map(({ overview, counterparty: cp, relatedSettlements }) => {
                      const groupMembers = membersByGroupId.get(overview.groupId) || [];
                      const isOwesYou = cp.simplifiedNetPaise > 0;
                      const isYouOwe = cp.simplifiedNetPaise < 0;
                      const payerId = isOwesYou ? cp.counterpartyMemberId : overview.selfMemberId;
                      const receiverId = isOwesYou ? overview.selfMemberId : cp.counterpartyMemberId;

                      return (
                        <div
                          key={JSON.stringify([overview.groupId, cp.counterpartyMemberId])}
                          className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-indigo-100 dark:border-slate-800 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                                {overview.groupName}
                              </p>
                              <p
                                className={`text-xs font-bold tabular-nums ${
                                  isOwesYou
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : isYouOwe
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-slate-500'
                                }`}
                              >
                                {isOwesYou
                                  ? `Owes you ${formatPaiseINR(cp.simplifiedNetPaise)}`
                                  : isYouOwe
                                  ? `You owe ${formatPaiseINR(Math.abs(cp.simplifiedNetPaise))}`
                                  : 'Settled in this group'}
                              </p>
                            </div>

                            {groupCtx && cp.simplifiedNetPaise !== 0 && cp.maxDirectSettlementPaise > 0 &&
                              groupMembers.some(member => member.memberId === overview.selfMemberId && member.status === 'active') && (
                              <button
                                type="button"
                                onClick={() =>
                                  setGroupSettleTarget({
                                    groupId: overview.groupId,
                                    groupName: overview.groupName,
                                    members: groupMembers,
                                    selfMemberId: overview.selfMemberId,
                                    payerMemberId: payerId,
                                    receiverMemberId: receiverId,
                                    initialAmountRupees: paiseToRupees(Math.abs(cp.simplifiedNetPaise)).toString(),
                                  })
                                }
                                className="min-h-[40px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shrink-0 cursor-pointer"
                              >
                                Settle
                              </button>
                            )}
                          </div>

                          {cp.entries.length > 0 && (
                            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-[11px]">
                              {[
                                { kind: 'expense_obligation', label: 'Consolidated expense obligation', amountPaise: cp.consolidatedExpensePaise, detail: undefined },
                                { kind: 'settlement_net', label: 'Consolidated settlements', amountPaise: cp.consolidatedSettlementPaise, detail: undefined },
                                ...cp.entries.filter(entry => entry.kind === 'simplification_adjustment'),
                              ].map(entry => (
                                <div key={entry.kind} className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
                                  <span className="truncate" title={entry.detail}>
                                    {entry.label}
                                  </span>
                                  <span className="font-bold tabular-nums text-slate-900 dark:text-white shrink-0">
                                    {entry.amountPaise >= 0 ? '+' : '-'}
                                    {formatPaiseINR(Math.abs(entry.amountPaise))}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                          {cp.expenseObligations.length > 0 && (
                            <div className="space-y-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                              {cp.expenseObligations.map(expense => (
                                <div key={expense.id} className="flex justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                                  <span>{formatDate(expense.date)} · {expense.title}</span>
                                  <strong className="shrink-0 tabular-nums">
                                    {expense.amountPaise < 0 ? '−' : '+'}{formatPaiseINR(Math.abs(expense.amountPaise))}
                                  </strong>
                                </div>
                              ))}
                            </div>
                          )}
                          {relatedSettlements.length > 0 && (
                            <details className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                              <summary className="text-xs font-semibold text-slate-500 cursor-pointer">
                                Settlement history
                              </summary>
                              {relatedSettlements.map(s => {
                                const pk = groupPostingKey(currentAuthUid, overview.groupId, 'settlement', s.id);
                                const localLink = groupSettlementLinks?.[pk];
                                const nonCash = s.classification === 'non_cash_adjustment' || transactions.some(tx => tx.groupPostingKey === pk && tx.groupSettlementAdjustmentPaise !== undefined);
                                const linkedTx = transactions.find(
                                  tx =>
                                    (localLink?.transactionId && tx.id === localLink.transactionId) ||
                                    ((tx.groupPostingKey === pk || tx.groupSettlementId === s.id) &&
                                      (tx.isHistoricalGroupPayment || tx.linkedExistingSettlement)),
                                );
                                const isLinked = Boolean(linkedTx || localLink);
                                const isDiscrepancy = Boolean(linkedTx?.tags?.includes('SharedSettlementDiffers'));

                                return (
                                  <div key={s.id} className="flex items-center justify-between gap-2 text-[11px]">
                                    <div className="min-w-0 flex-1">
                                      <span className="text-slate-600 dark:text-slate-300 truncate block">
                                        {formatDate(s.date || toInputDate(new Date(s.createdAt || Date.now())))} ·{' '}
                                        {nonCash ? 'Debt Ledger adjustment' : s.payerUID === overview.selfMemberId ? 'You paid' : 'You received'}{' '}
                                        <strong className="tabular-nums">{formatPaiseINR(s.amountPaise)}</strong>
                                      </span>
                                      {isDiscrepancy && (
                                        <span className="inline-flex items-center gap-1 mt-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                          <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                          Differs from linked Passbook entry
                                        </span>
                                      )}
                                    </div>
                                    {nonCash ? (
                                      localLink?.mode === 'non_cash_review' ? (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setNonCashReviewTarget({
                                              groupId: overview.groupId,
                                              groupName: overview.groupName,
                                              members: groupMembers,
                                              selfMemberId: overview.selfMemberId,
                                              settlement: s,
                                            })
                                          }
                                          className="min-h-[34px] px-2.5 py-1 rounded-xl text-[11px] font-bold flex items-center gap-1 border border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 cursor-pointer shrink-0"
                                          title="Automatic adjustment requires review. Click to review."
                                        >
                                          <AlertTriangle className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                                          <span>Review Adjustment</span>
                                        </button>
                                      ) : (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 shrink-0">
                                          Non-cash Adjustment
                                        </span>
                                      )
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setGroupLinkTarget({
                                            groupId: overview.groupId,
                                            groupName: overview.groupName,
                                            members: groupMembers,
                                            selfMemberId: overview.selfMemberId,
                                            settlement: s,
                                          })
                                        }
                                        className={`min-h-[34px] px-2.5 py-1 rounded-xl text-[11px] font-bold flex items-center gap-1 border shrink-0 cursor-pointer ${
                                          isDiscrepancy
                                            ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800/70'
                                            : isLinked
                                            ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                            : 'bg-sky-50 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
                                        }`}
                                        title={
                                          isDiscrepancy
                                            ? 'Shared settlement differs from linked Passbook entry. Click to review.'
                                            : 'Attribute to a local account or link an existing Passbook transaction'
                                        }
                                      >
                                        {isDiscrepancy ? (
                                          <AlertTriangle className="w-3 h-3" />
                                        ) : isLinked ? (
                                          <CheckCircle2 className="w-3 h-3" />
                                        ) : (
                                          <Link2 className="w-3 h-3" />
                                        )}
                                        <span>
                                          {isDiscrepancy
                                            ? 'Differs · Review'
                                            : linkedTx?.linkedExistingSettlement || localLink?.mode === 'existing_tx'
                                            ? 'Linked Tx'
                                            : isLinked
                                            ? 'Account Linked'
                                            : 'Link Account / Tx'}
                                        </span>
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </details>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {(activeRow?.closedGroupHistory?.length ?? 0) > 0 && (
                <section className="mb-4 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/10 overflow-hidden" aria-label="Closed group history">
                  <div className="px-4 py-3 border-b border-amber-100 dark:border-amber-900/50 flex items-center justify-between">
                    <div className="text-xs font-extrabold text-amber-900 dark:text-amber-200">Closed group history</div>
                    <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">Read only · excluded from balance</span>
                  </div>
                  <div className="divide-y divide-amber-100 dark:divide-amber-900/40">
                    {activeRow!.closedGroupHistory.map(entry => (
                      <div key={entry.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-800 dark:text-slate-100 truncate">{entry.description}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {formatDate(entry.date)} · {entry.groupName} · {entry.kind === 'expense' ? 'Expense' : 'Settlement'}
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">{entry.memberNames.join(', ')}</div>
                        </div>
                        <strong className="shrink-0 tabular-nums text-slate-700 dark:text-slate-200">
                          {entry.direction === 'owes_you' ? 'Owes you ' : entry.direction === 'you_owe' ? 'You owed ' : entry.direction === 'you_paid' ? 'You paid ' : 'You received '}
                          {formatPaiseINR(entry.amountPaise)}
                        </strong>
                      </div>
                    ))}
                  </div>
                </section>
              )}

                {!activeRow?.displayedTransactions.length ? (
                  activeContactGroupObligations.length === 0 && <div className="py-10 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-400">
                    No records logged for this contact yet.
                  </div>
                ) : !displayedContactTransactions.length ? (
                  <div className="py-10 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-400">No transactions match these filters.</div>
                ) : (
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
                    {displayedContactTransactions.map((tx, index, rows) => {
                      const isAdjustment = tx.groupSettlementAdjustmentPaise !== undefined;
                      const isLentRecord = isAdjustment ? tx.groupSettlementAdjustmentPaise! < 0
                        : tx.tags?.includes('Paid') || tx.tags?.includes('Lent') || tx.type === 'expense';
                      const isGroupLinked = isGroupExpenseLinkedTransaction(tx);
                      return (
                        <React.Fragment key={tx.id}>
                        {detailSort === 'newest' || detailSort === 'oldest' ? (index === 0 || rows[index - 1].date !== tx.date) && <div className="sticky top-0 z-10 px-3 py-1.5 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-white/95 dark:bg-slate-900/95 backdrop-blur">{formatDate(tx.date)}</div> : null}
                        <div
                          onClick={() => setSelectedDebtTxForAction(tx)}
                          className="p-3.5 sm:p-4 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`w-8 h-8 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                                isLentRecord
                                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {isLentRecord ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownLeft className="w-4 h-4" />}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate block">
                                  {tx.note || (isLentRecord ? 'Paid / Lent' : 'Received / Repaid')}
                                </span>
                                {isGroupLinked && (
                                  <span className="shrink-0 text-[9px] font-semibold px-1.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-800/40 flex items-center gap-0.5">
                                    <Lock className="w-2.5 h-2.5" />
                                    <span>{isAdjustment ? 'Non-cash' : 'Group Split'}</span>
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-slate-400 block">
                                {formatDate(tx.date)} {tx.fromAccountName ? `• ${tx.fromAccountName}` : ''}
                              </span>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <span
                              className={`text-xs sm:text-sm font-extrabold tabular-nums block ${
                                isLentRecord
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {isLentRecord ? `-${formatINR(tx.amount)}` : `+${formatINR(tx.amount)}`}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {isGroupLinked ? 'Tap for details' : 'Tap to manage'}
                            </span>
                          </div>
                        </div>
                        </React.Fragment>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Floating Action Button for Adding Record */}
              {activeRow?.isPersonalContact && <div className="fixed sm:absolute bottom-[calc(6rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] right-5 z-20">
                <button
                  type="button"
                  onClick={handleOpenAddRecord}
                  className="w-14 h-14 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center shadow-xl shadow-emerald-600/30 hover:scale-105 active:scale-95 transition-all cursor-pointer"
                  title="Add Record"
                >
                  <Plus className="w-6 h-6 stroke-[2.5]" />
                </button>
              </div>}
            </div>
          </div>
        )}

        {/* SCREEN 4: ADD RECORD */}
        {currentScreen === 'add_record' && activeContact && (
          <div className="flex flex-col h-full bg-white dark:bg-slate-900 keyboard-aware-screen">
            <div className="flex items-center justify-between px-4 pb-3.5 pt-[calc(0.875rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] border-b border-slate-100 dark:border-slate-800 shrink-0 keyboard-form-heading">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setCurrentScreen('contact_detail')}
                  className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {editingDebtTx ? 'Edit Debt Entry' : `Add Record for ${activeContact.personName}`}
                  </h3>
                  {editingDebtTx && <p className="text-[11px] text-slate-500 dark:text-slate-400">Editing the existing {recordType === 'paid' ? 'Paid (Lent)' : 'Received'} entry. Contact, direction and repayment classification stay unchanged.</p>}
                </div>
              </div>
            </div>

            <form id={keyboardFormId + '-debt-record'} onSubmit={handleRecordSubmit} className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4 keyboard-aware-scroll overscroll-contain">
              {!editingDebtTx && <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setRecordType('paid')}
                  className={`py-2 rounded-lg transition-all cursor-pointer ${
                    recordType === 'paid'
                      ? 'bg-emerald-600 text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
                  }`}
                >
                  Paid (Lent)
                </button>
                <button
                  type="button"
                  onClick={() => setRecordType('received')}
                  className={`py-2 rounded-lg transition-all cursor-pointer ${
                    recordType === 'received'
                      ? 'bg-rose-600 text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-rose-600 dark:hover:text-rose-400'
                  }`}
                >
                  Received
                </button>
                <button
                  type="button"
                  onClick={() => setRecordType('adjustment')}
                  className={`py-2 rounded-lg transition-all cursor-pointer ${
                    recordType === 'adjustment'
                      ? 'bg-purple-600 text-white shadow-xs font-bold'
                      : 'text-slate-500 hover:text-purple-600 dark:hover:text-purple-400'
                  }`}
                >
                  Adjustment
                </button>
              </div>}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Amount (₹) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  autoFocus
                  value={recordAmount}
                  onChange={(e) => setRecordAmount(e.target.value)}
                  disabled={Boolean(editingDebtTx && editEligibility && !editEligibility.canEditAmountDate)}
                  placeholder="0.00"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-lg font-bold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500 tabular-nums"
                />
                {editingDebtTx && editEligibility && !editEligibility.canEditAmountDate && <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{editEligibility.reason} You can still update the note and account.</p>}
              </div>

              {recordType !== 'adjustment' && (editingDebtTx ? editEligibleAccounts.length > 0 : eligibleAccounts.length > 0) && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Funding Bank Account
                  </label>
                  {(() => {
                    const selected = recordPickerAccounts.find((account) => account.id === recordAccountId);
                    return (
                      <button
                        type="button"
                        aria-label={selected ? `Funding account, ${selected.name}` : 'Funding account, choose account'}
                        aria-haspopup="dialog"
                        onClick={() => setIsRecordAccountPickerOpen(true)}
                        className="flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-bold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {selected ? <AccountAvatar account={selected} size="sm" /> : <Landmark className="h-4 w-4 shrink-0 text-slate-500" />}
                        <span className="min-w-0 flex-1 truncate">{selected?.name ?? 'Choose an account'}</span>
                        {selected && <span className="shrink-0 tabular-nums">{formatINR(selected.balance)}</span>}
                        <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                      </button>
                    );
                  })()}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Date
                </label>
                <button
                  type="button"
                  onClick={() => setActiveDatePicker({ target: 'record', title: 'Transaction Date' })}
                  disabled={Boolean(editingDebtTx && editEligibility && !editEligibility.canEditAmountDate)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white text-left flex items-center justify-between cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <span>{recordDate ? formatToM3Date(new Date(recordDate)) : 'Select date'}</span>
                  <Calendar className="w-4 h-4 text-emerald-600" />
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Note / Description (Optional)
                </label>
                <input
                  type="text"
                  value={recordNote}
                  onChange={(e) => setRecordNote(e.target.value)}
                  placeholder="e.g. UPI transfer, cash returned"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

            </form>
            <div className="flex items-center justify-end gap-2 keyboard-form-actions modal-bottom-actions px-4 py-3 text-xs">
              <button
                type="button"
                onClick={() => { setEditingDebtTx(null); setCurrentScreen('contact_detail'); }}
                className="px-4 py-2.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit" form={keyboardFormId + '-debt-record'}
                disabled={isSubmittingRecord || !recordAmount || parseFloat(recordAmount) <= 0}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl shadow-md transition-all cursor-pointer"
              >
                {isSubmittingRecord ? 'Saving…' : editingDebtTx ? 'Save Changes' : 'Save Record'}
              </button>
            </div>
            <AccountSelectFullScreenModal
              isOpen={isRecordAccountPickerOpen}
              onClose={() => setIsRecordAccountPickerOpen(false)}
              onSelect={(account) => {
                setRecordAccountId(account.id);
                setIsRecordAccountPickerOpen(false);
              }}
              selectedAccountId={recordAccountId}
              accounts={recordPickerAccounts}
              allowSystemDebtAccount={Boolean(editingDebtTx && recordPickerAccounts.find((account) => account.id === recordAccountId)?.isSystemDebtAccount)}
              title="Select funding account"
              subtitle="Choose the account used for this debt record"
            />
          </div>
        )}
      </div>

      <SortOptionsDialog
        isOpen={isContactSortOpen}
        value={contactSort}
        options={[
          { id: 'name-asc', label: 'Name A–Z' },
          { id: 'name-desc', label: 'Name Z–A' },
          { id: 'receivable', label: 'Highest receivable' },
          { id: 'payable', label: 'Highest payable' },
          { id: 'absolute', label: 'Highest outstanding' },
          { id: 'recent', label: 'Most recently active' },
        ]}
        onChange={(value) => setContactSort(value as typeof contactSort)}
        onClose={() => setIsContactSortOpen(false)}
        title="Sort Contacts"
      />

      {/* Date Picker Dialog */}
      {activeDatePicker && (
        <MaterialDatePickerDialog
          isOpen={Boolean(activeDatePicker)}
          title={activeDatePicker.title}
          initialDate={
            activeDatePicker.target === 'contact' && contactDueDate
              ? new Date(contactDueDate)
              : activeDatePicker.target === 'edit_contact' && editDueDateVal
              ? new Date(editDueDateVal)
              : recordDate
              ? new Date(recordDate)
              : new Date()
          }
          onClose={() => setActiveDatePicker(null)}
          onSelect={(selectedDateObj) => {
            const formatted = toInputDate(selectedDateObj);
            if (activeDatePicker.target === 'contact') {
              setContactDueDate(formatted);
            } else if (activeDatePicker.target === 'edit_contact') {
              setEditDueDateVal(formatted);
            } else if (activeDatePicker.target === 'record') {
              setRecordDate(formatted);
            }
            setActiveDatePicker(null);
          }}
        />
      )}

      {/* Contact Edit Modal / Sheet */}
      {isEditingContact && activeContact && (
        <div
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-xs animate-in fade-in"
          onClick={() => setIsEditingContact(false)}
        >
          <div className="absolute inset-0 flex items-center justify-center keyboard-picker-viewport keyboard-aware-screen keyboard-aware-overlay">
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col min-h-0 max-h-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800 keyboard-form-heading shrink-0 px-5 pt-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Contact</h3>
              <button
                type="button"
                onClick={() => setIsEditingContact(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form id={keyboardFormId + '-debt-contact-edit'} onSubmit={handleSaveContactEdit} className="space-y-3 keyboard-aware-scroll overflow-y-auto overscroll-contain flex-1 min-h-0 px-5 py-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Name
                </label>
                <input
                  type="text"
                  required
                  value={editNameVal}
                  onChange={(e) => setEditNameVal(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Phone
                </label>
                <input
                  type="tel"
                  value={editPhoneVal}
                  onChange={(e) => setEditPhoneVal(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Due Date
                </label>
                <button
                  type="button"
                  onClick={() => setActiveDatePicker({ target: 'edit_contact', title: 'Edit Due Date' })}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white text-left flex items-center justify-between cursor-pointer"
                >
                  <span>{editDueDateVal ? formatToM3Date(new Date(editDueDateVal)) : 'Select due date'}</span>
                  <Calendar className="w-4 h-4 text-emerald-600" />
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Notes
                </label>
                <input
                  type="text"
                  value={editNotesVal}
                  onChange={(e) => setEditNotesVal(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

            </form>
            <div className="flex items-center justify-between keyboard-form-actions modal-bottom-actions px-4 py-3 text-xs">
              <button
                type="button"
                onClick={() => setConfirmDeleteContact(true)}
                className="px-3 py-2 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl transition-colors cursor-pointer"
              >
                Delete Contact
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsEditingContact(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit" form={keyboardFormId + '-debt-contact-edit'}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl shadow-md transition-all cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* Delete Contact Confirmation Modal */}
      {confirmDeleteContact && activeContact && (
        <div className="fixed inset-0 z-70 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Delete Contact?</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Are you sure you want to delete <strong className="text-slate-700 dark:text-slate-200">{activeContact.personName}</strong>? All associated debt records will be removed.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteContact(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteContact}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer"
              >
                Yes, Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Debt Transaction Record Action Sheet */}
      {selectedDebtTxForAction && !confirmDeleteRecord && (
        <div
          className="fixed inset-0 z-70 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 pt-[var(--safe-area-top,env(safe-area-inset-top,0px))] sm:p-4 animate-in fade-in"
          onClick={() => setSelectedDebtTxForAction(null)}
        >
          <div
            className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl p-5 pb-[calc(1.25rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Debt Entry</h3>
                <p className="text-xs text-slate-400">{formatDate(selectedDebtTxForAction.date)}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDebtTxForAction(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 shrink-0">Particulars</span>
                <span className="font-semibold text-slate-900 dark:text-white text-right break-words">
                  {selectedDebtTxForAction.note || 'Debt record'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 shrink-0">Amount</span>
                <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatINR(selectedDebtTxForAction.amount)}
                </span>
              </div>
              {selectedDebtTxForAction.fromAccountName && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">Account</span>
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                  {selectedDebtTxForAction.groupSettlementAdjustmentPaise !== undefined ? 'Debt Ledger · Non-cash' : selectedDebtTxForAction.fromAccountName}
                  </span>
                </div>
              )}
            </div>

            {isGroupExpenseLinkedTransaction(selectedDebtTxForAction) && (
              <div className="p-3 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 flex items-start gap-2 text-xs text-indigo-800 dark:text-indigo-200">
                <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                <span>
                  <strong>Linked to Group Split:</strong> Delete this expense or settlement from <strong>Split Expenses</strong> to remove it from Passbook and Debts.
                </span>
              </div>
            )}

            {selectedEditEligibility && !selectedEditEligibility.eligible && !isGroupExpenseLinkedTransaction(selectedDebtTxForAction) && (
              <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-200">
                Editing unavailable: {selectedEditEligibility.reason}
              </div>
            )}

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={!selectedEditEligibility?.eligible}
                onClick={handleOpenEditRecord}
                title={selectedEditEligibility?.eligible ? 'Edit transaction' : selectedEditEligibility?.reason || 'Editing unavailable'}
                className={`min-h-[42px] px-2 rounded-xl font-bold text-[11px] flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed disabled:opacity-55 ${selectedEditEligibility?.eligible
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                }`}
              >
                {selectedEditEligibility?.eligible ? <Edit2 className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                <span>Edit</span>
              </button>

              {isGroupExpenseLinkedTransaction(selectedDebtTxForAction) ? (
                <button
                  type="button"
                  onClick={() => showToast('Cannot delete a group expense or settlement entry here. Delete it from Split Expenses instead.', 'error')}
                  className="min-h-[42px] px-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700 font-semibold text-[11px] flex items-center justify-center gap-1 cursor-not-allowed"
                  title="Delete this linked record in Split Expenses"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteRecord(true)}
                  className="min-h-[42px] px-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900 hover:bg-rose-100 font-bold text-[11px] flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              )}

              <button
                type="button"
                disabled={!activeContact}
                onClick={() => {
                  const tx = selectedDebtTxForAction;
                  if (!activeContact) return;
                  setSelectedDebtTxForAction(null);
                  setCustomShareState({ isOpen: true, debt: activeContact, transaction: tx });
                }}
                className="min-h-[42px] px-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-55 text-white font-bold text-[11px] flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Record Confirmation Modal */}
      {confirmDeleteRecord && selectedDebtTxForAction && (
        <div className="fixed inset-0 z-70 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Delete Transaction Record?</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Remove record of <strong className="text-slate-700 dark:text-slate-200">{formatINR(selectedDebtTxForAction.amount)}</strong>? This will adjust the contact's net balance.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedDebtTxForAction(null);
                  setConfirmDeleteRecord(false);
                }}
                className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteRecord}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer"
              >
                Yes, Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit-Approval Duplicate Confirmed-UID Contact Merge Modal */}
      {mergeModalGroup && (
        <div
          className="fixed inset-0 z-70 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setMergeModalGroup(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <GitMerge className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Merge Contacts
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Choose the contact to keep. Personal records and group history stay intact. Different verified accounts and conflicting slots in one group cannot be merged.
                </p>
              </div>
            </div>

            <div className="space-y-2 max-h-60 overflow-y-auto">
              {mergeModalGroup.contacts.map((c) => {
                const isSelected = (mergeTargetDebtId || mergeModalGroup.contacts[0]?.id) === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setMergeTargetDebtId(c.id)}
                    className={`w-full p-3 rounded-2xl border text-left flex items-center justify-between gap-2 cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-indigo-50/70 dark:bg-indigo-950/30 border-indigo-500'
                        : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <span>{c.personName}</span>
                        {c.linkedUid && <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {c.email || c.phone || (c.linkedUid ? 'Verified UID contact' : 'Local contact')}
                      </div>
                    </div>
                    <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                      {isSelected ? 'Primary' : 'Merge into primary'}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setMergeModalGroup(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const primaryId = mergeTargetDebtId || mergeModalGroup.contacts[0].id;
                  const sourceIds = mergeModalGroup.contacts
                    .map((c) => c.id)
                    .filter((id) => id !== primaryId);
                  if (mergeDuplicateDebtContacts({ targetDebtId: primaryId, sourceDebtIds: sourceIds })) {
                    setMergeModalGroup(null);
                  }
                }}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer"
              >
                Approve &amp; Merge
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Transaction Share Modal */}
      <CustomTransactionShareModal
        isOpen={customShareState.isOpen}
        onClose={() => setCustomShareState({ isOpen: false, debt: null, transaction: null })}
        debt={customShareState.debt!}
        transaction={customShareState.transaction}
        summaryBalance={activeRow?.individual.netBalance}
      />

      {/* Shared Canonical Group Settlement Modal */}
      {groupCtx && groupSettleTarget && (
        <CanonicalGroupSettlementModal
          isOpen={Boolean(groupSettleTarget)}
          onClose={() => setGroupSettleTarget(null)}
          groupId={groupSettleTarget.groupId}
          groupName={groupSettleTarget.groupName}
          members={groupSettleTarget.members}
          selfMemberId={groupSettleTarget.selfMemberId}
          payerMemberId={groupSettleTarget.payerMemberId}
          receiverMemberId={groupSettleTarget.receiverMemberId}
          initialAmountRupees={groupSettleTarget.initialAmountRupees}
          onSettled={() => {
            void loadDerivedGroupInputs();
          }}
          onSwitchToLinkExisting={existingSettlement => {
            const target = groupSettleTarget;
            setGroupSettleTarget(null);
            setGroupLinkTarget({
              groupId: target.groupId,
              groupName: target.groupName,
              members: target.members,
              selfMemberId: target.selfMemberId,
              settlement: existingSettlement,
            });
          }}
        />
      )}

      {/* Non-Cash Adjustment Review Modal */}
      {nonCashReviewTarget && (
        <NonCashReviewModal
          isOpen={Boolean(nonCashReviewTarget)}
          onClose={() => {
            setNonCashReviewTarget(null);
            void loadDerivedGroupInputs();
          }}
          onResolved={() => {
            void loadDerivedGroupInputs();
          }}
          groupId={nonCashReviewTarget.groupId}
          groupName={nonCashReviewTarget.groupName}
          settlement={nonCashReviewTarget.settlement}
          members={nonCashReviewTarget.members}
          selfMemberId={nonCashReviewTarget.selfMemberId}
          uid={currentAuthUid}
        />
      )}

      {/* Personal Bank / Existing Transaction Link Modal */}
      {groupLinkTarget && (
        <SettlementBankLinkModal
          isOpen={Boolean(groupLinkTarget)}
          onClose={() => {
            setGroupLinkTarget(null);
            void loadDerivedGroupInputs();
          }}
          groupId={groupLinkTarget.groupId}
          groupName={groupLinkTarget.groupName}
          settlement={groupLinkTarget.settlement}
          members={groupLinkTarget.members}
          selfMemberId={groupLinkTarget.selfMemberId}
          uid={currentAuthUid}
        />
      )}
      {showDebtScrollTop && <button type="button" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} className="fixed bottom-24 right-4 z-40 w-9 h-9 rounded-full bg-slate-900/90 dark:bg-white/90 text-white dark:text-slate-900 shadow-lg flex items-center justify-center" aria-label="Scroll to top" title="Scroll to top"><ArrowUp className="w-4 h-4" /></button>}
    </div>
  );
};
