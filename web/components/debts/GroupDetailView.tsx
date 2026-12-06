import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useSplitWeb, useRegisterWebOverlay } from '../../context/SplitWebContext';
import { SPLIT_EXPENSE_CATEGORIES } from '../../data/splitCategories';
import type { ExpenseGroup, GroupExpense } from '@src/types/index';
import { formatPaiseINR, paiseToRupees, rupeesToPaise } from '@src/types/groupExpense';
import { createGroupMemberIdResolver } from '@src/utils/groupBalanceEngine';
import { formatINR, formatDate, toInputDate } from '@src/utils/formatters';
import {
  calculateGroupBalances,
  getMemberDisplayName,
  getMemberPhone,
  SimplifiedDebtTransfer,
} from '@src/utils/groupExpenseEngine';
import { AddGroupExpenseModal } from './AddGroupExpenseModal';
import { GroupReportModal } from './GroupReportModal';
import { GroupShareModal } from './GroupShareModal';
import { generateGroupReportWhatsAppText } from '../../utils/groupReportEngine';
import type { ConstantGroupJoinCredentials } from '@src/services/firebase/invitationService';
import { formatInvitationShareMessage } from '@src/services/invitationLinks';
import { getCurrentGroupUser } from '@src/services/firebase/authService';
import { signInWithGoogle } from '../../services/firebase/browserGoogleAuth';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { getGlobalGroupRepository } from '@src/groupExpenseRepository/indexedDbRepository';
import type { Expense, GroupDeletionEligibilityResult, RepositoryConflict, Settlement } from '@src/groupExpenseRepository/domain';
import { SyncGlobeBadge } from '../common/SyncGlobeBadge';
import { filterGroupHistory, timelineToDateRange, type GroupHistoryType, type TimelineFilter } from '@src/utils/transactionList';
import { TransactionHistoryControls } from '@src/components/common/TransactionHistoryControls';
import { MaterialDatePickerDialog } from '../common/MaterialDatePickerDialog';
import {
  ArrowLeft,
  Plus,
  Share2,
  Receipt,
  Users,
  Sparkles,
  CheckCircle2,
  Trash2,
  Edit2,
  Scale,
  X,
  MessageCircle,
  UserPlus,
  FileSpreadsheet,
  Archive,
  Copy,
  Check,
  KeyRound,
  Link2,
  Loader2,
  RotateCcw,
  AlertTriangle,
  ArrowLeftRight,
  RefreshCw,
  UserCog,
  ArrowUp,
} from 'lucide-react';

interface GroupDetailViewProps {
  groupId: string;
  onBack: () => void;
  showBackButton?: boolean;
}

export const GroupDetailView: React.FC<GroupDetailViewProps> = ({
  groupId,
  onBack,
  showBackButton = true,
}) => {
  const { showToast } = useSplitWeb();

  const {
    activeGroup,
    myGroups,
    deletedGroups,
    activeMembers,
    activeExpenses,
    expenseIngestion,
    isLoadingGroupDetail,
    activeSettlements,
    groupUser,
    setActiveGroupId,
    syncStatus,
    retrySyncFailures,
    updateGroup,
    archiveGroup,
    unarchiveGroup,
    deleteGroup,
    deleteGroupWithMode,
    evaluateDeletionEligibility,
    restoreGroup,
    hardDeleteGroupPermanently,
    addMemberToGroup,
    removeMemberFromGroup,
    reinviteMember,
    identityCorrectionRequests,
    requestIdentityCorrection,
    confirmIdentityCorrection,
    cancelIdentityCorrection,
    deleteExpense,
    createSettlement,
    reviewSettlement,
    deleteSettlement,
    getConstantJoinCredentials,
  } = useGroupExpenseContext();

  useEffect(() => {
    setActiveGroupId(groupId);
    return () => setActiveGroupId(null);
  }, [groupId, setActiveGroupId]);

  const [financialConflicts, setFinancialConflicts] = useState<RepositoryConflict[]>([]);
  useEffect(() => {
    const repo = getGlobalGroupRepository();
    const uid = groupUser?.uid ?? 'user_me';
    let stopped = false;
    let generation = 0;
    const refresh = async () => {
      const version = ++generation;
      const found: RepositoryConflict[] = [];
      let cursor: string | undefined;
      do {
        const page = await repo.listConflicts(groupId, { limit: 200, cursor });
        found.push(
          ...page.items.filter((item) => {
            const value = item.localValue as { entity?: Expense; expense?: Expense };
            const original = value.entity ?? value.expense ?? (item.localValue as Settlement);
            const author = original?.provenance;
            return (
              item.adoptedSharedHead &&
              !item.resolvedAt &&
              (author?.authenticatedUploaderUid ?? author?.localIdentityId) === uid
            );
          })
        );
        cursor = page.nextCursor;
      } while (cursor && !stopped);
      if (!stopped && version === generation) setFinancialConflicts(found);
    };
    const reload = () => void refresh().catch((error) => console.warn('[Group conflicts]', error));
    reload();
    const unsubscribe = repo.subscribe(groupId, reload);
    return () => {
      stopped = true;
      unsubscribe();
    };
  }, [groupId, groupUser?.uid]);

  const reviewConflict = async (id: string, reapply: boolean) => {
    try {
      const uid = groupUser?.uid ?? 'user_me';
      await getGlobalGroupRepository().reviewAdoptedConflict(id, reapply, {
        localIdentityId: uid,
        deviceId: 'device_default',
        authenticatedUploaderUid: uid === 'user_me' ? undefined : uid,
      });
      showToast(reapply ? 'Draft reapplied to the shared version' : 'Shared version kept', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to review this change', 'error');
    }
  };

  const resolveMember = useMemo(() => createGroupMemberIdResolver(activeMembers), [activeMembers]);
  const currentMemberId = resolveMember(groupUser?.uid ?? 'user_me');
  const hasLegacySelf = activeMembers.some((member) => member.memberId === 'user_me');
  const resolveLegacyMember = useMemo(
    () => (id: string) => (id === 'user_me' && !hasLegacySelf ? currentMemberId : resolveMember(id)),
    [currentMemberId, hasLegacySelf, resolveMember]
  );
  const viewerBindings = activeMembers.filter(
    (member) => member.uid === (groupUser?.uid ?? 'user_me') && member.status === 'active'
  );
  const canDeleteExpense = viewerBindings.length === 1;
  const canRecordSettlement = viewerBindings.length === 1;
  const rawGroup =
    activeGroup?.id === groupId
      ? activeGroup
      : myGroups.find((g) => g.id === groupId) ?? deletedGroups.find((g) => g.id === groupId);

  const currentMemberRecord = activeMembers.find(member => member.memberId === currentMemberId);
  const isOwner = Boolean(
    (groupUser?.uid && groupUser.uid !== 'user_me' && rawGroup?.createdBy === groupUser.uid) ||
    currentMemberRecord?.role === 'admin',
  );
  const group = useMemo<ExpenseGroup | null>(() => {
    if (!rawGroup) return null;
    const ids = activeMembers.length > 0 ? activeMembers.map((member) => member.memberId) : rawGroup.memberIds ?? [];
    const uids = 'memberUIDs' in rawGroup ? rawGroup.memberUIDs : [];
    return {
      ...rawGroup,
      createdAt: typeof rawGroup.createdAt === 'number' ? new Date(rawGroup.createdAt).toISOString() : rawGroup.createdAt,
      syncStatus: rawGroup.syncStatus === 'synced' || rawGroup.syncStatus === 'pending' ? rawGroup.syncStatus : undefined,
      memberIds: [...new Set([...ids, ...uids].filter(Boolean).map(resolveLegacyMember))],
    };
  }, [activeMembers, rawGroup, resolveLegacyMember]);

  const userProfileName = groupUser?.displayName || 'You';

  const [activeTab, setActiveTab] = useState<'transactions' | 'balances'>('transactions');
  const [confirmDeleteExpense, setConfirmDeleteExpense] = useState(false);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [deletionEligibility, setDeletionEligibility] = useState<GroupDeletionEligibilityResult | null>(null);
  const [eligibilityError, setEligibilityError] = useState<string | null>(null);
  const [isDeletingGroupAction, setIsDeletingGroupAction] = useState(false);
  const [isRestoringGroup, setIsRestoringGroup] = useState(false);
  const [confirmHardDeleteDetail, setConfirmHardDeleteDetail] = useState(false);

  const [isEditGroupOpen, setIsEditGroupOpen] = useState(false);
  const [editGroupName, setEditGroupName] = useState('');
  const [editGroupDescription, setEditGroupDescription] = useState('');
  const [isSavingGroupEdit, setIsSavingGroupEdit] = useState(false);

  const [isAddExpenseOpen, setIsAddExpenseOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<GroupExpense | null>(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [shareModalState, setShareModalState] = useState<{
    isOpen: boolean;
    expense?: GroupExpense | null;
    settlement?: SimplifiedDebtTransfer | null;
  }>({ isOpen: false });

  const [settleModalData, setSettleModalData] = useState<{
    isOpen: boolean;
    settlementId: string;
    fromId: string;
    fromName: string;
    toId: string;
    toName: string;
    amount: number;
    phone?: string;
  } | null>(null);

  const [settleAmount, setSettleAmount] = useState('');
  const [duplicatePayment, setDuplicatePayment] = useState({ required: false, confirmed: false });
  const [isRecordingSettlement, setIsRecordingSettlement] = useState(false);
  const settlementInFlight = useRef(false);
  const [settleDate, setSettleDate] = useState(toInputDate(new Date()));
  const [settleNote, setSettleNote] = useState('');

  const [selectedExpenseForView, setSelectedExpenseForView] = useState<GroupExpense | null>(null);

  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  const [membersExpanded, setMembersExpanded] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberPhone, setNewMemberPhone] = useState('');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [isAddingMember, setIsAddingMember] = useState(false);

  const [confirmDeleteSettlementId, setConfirmDeleteSettlementId] = useState<string | null>(null);
  const [isDeletingSettlement, setIsDeletingSettlement] = useState(false);

  const [isShareInviteOpen, setIsShareInviteOpen] = useState(false);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [constantCreds, setConstantCreds] = useState<ConstantGroupJoinCredentials | null>(null);
  const [copiedInviteField, setCopiedInviteField] = useState<'link' | 'code' | null>(null);

  const [reinviteTarget, setReinviteTarget] = useState<{ memberId: string; displayName: string; email: string } | null>(null);
  const [isIdentityModalOpen, setIsIdentityModalOpen] = useState(false);
  const [identityMode, setIdentityMode] = useState<'transfer' | 'swap'>('transfer');
  const [identitySourceId, setIdentitySourceId] = useState('');
  const [identityTargetId, setIdentityTargetId] = useState('');
  const [identityTargetEmail, setIdentityTargetEmail] = useState('');
  const [isSubmittingIdentity, setIsSubmittingIdentity] = useState(false);
  const [isReinviting, setIsReinviting] = useState(false);
  useRegisterWebOverlay(Boolean(reinviteTarget), 'group_reinvite_member_modal', 'Re-invite Member', () => setReinviteTarget(null));
  useRegisterWebOverlay(isIdentityModalOpen, 'group_identity_correction_modal', 'Correct Member Linking', () => setIsIdentityModalOpen(false));
  useRegisterWebOverlay(isAddExpenseOpen, 'group_add_expense_modal', 'Add Group Expense', () => setIsAddExpenseOpen(false));
  useRegisterWebOverlay(isReportModalOpen, 'group_detail_report_modal', 'Group Report', () => setIsReportModalOpen(false));
  useRegisterWebOverlay(isEditGroupOpen, 'group_edit_details_modal', 'Edit Group Details', () => setIsEditGroupOpen(false));
  useRegisterWebOverlay(!!settleModalData, 'group_settle_modal', 'Settle Balance', () => setSettleModalData(null));
  useRegisterWebOverlay(!!selectedExpenseForView, 'group_expense_view', 'Expense Details', () => {
    setSelectedExpenseForView(null);
    setConfirmDeleteExpense(false);
  });
  useRegisterWebOverlay(Boolean(selectedExpenseForView && confirmDeleteExpense), 'group_confirm_delete_expense', 'Confirm Delete Expense', () => setConfirmDeleteExpense(false));
  useRegisterWebOverlay(isAddMemberOpen, 'group_add_member_modal', 'Add Group Member', () => setIsAddMemberOpen(false));
  useRegisterWebOverlay(isShareInviteOpen, 'group_share_invite_modal', 'Share Group Invite', () => setIsShareInviteOpen(false));
  useRegisterWebOverlay(confirmDeleteGroup, 'group_confirm_delete_group', 'Confirm Delete Group', () => setConfirmDeleteGroup(false));
  useRegisterWebOverlay(confirmHardDeleteDetail, 'group_confirm_hard_delete', 'Confirm Permanent Delete', () => setConfirmHardDeleteDetail(false));
  useRegisterWebOverlay(Boolean(confirmDeleteSettlementId), 'group_confirm_delete_settlement', 'Confirm Delete Settlement', () => setConfirmDeleteSettlementId(null));

  const handleOpenEditGroup = () => {
    if (!group) return;
    setEditGroupName(group.name);
    setEditGroupDescription(group.description || '');
    setIsEditGroupOpen(true);
  };

  const handleSaveEditGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!group || !editGroupName.trim() || isSavingGroupEdit) return;
    setIsSavingGroupEdit(true);
    try {
      await updateGroup(group.id, {
        name: editGroupName.trim(),
        description: editGroupDescription.trim() || undefined,
      });
      showToast('Group details updated', 'success');
      setIsEditGroupOpen(false);
    } catch (err: any) {
      showToast(err?.message || 'Failed to update group details', 'error');
    } finally {
      setIsSavingGroupEdit(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberName.trim() || !group || isAddingMember) return;
    const email = newMemberEmail.trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast('Enter a valid Google account email address.', 'error');
      return;
    }

    const normalizedPhone = newMemberPhone.trim().replace(/[^0-9+]/g, '');
    const memberName = newMemberName.trim();
    const newMemberId = `m_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    setIsAddingMember(true);
    try {
      await addMemberToGroup(group.id, {
        memberId: newMemberId,
        uid: null,
        displayName: memberName,
        email: email || undefined,
        phone: normalizedPhone || undefined,
        role: 'member',
        status: 'pending',
        joinedAt: Date.now(),
        invitedBy: userProfileName,
      });

      showToast(email ? 'Member added. Their Gmail invite is available after cloud sync.' : 'Member added. Share the Secret Link or Joining Code so they can join.', 'success');
      setNewMemberName('');
      setNewMemberPhone('');
      setNewMemberEmail('');
      setIsAddMemberOpen(false);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to add member.', 'error');
    } finally {
      setIsAddingMember(false);
    }
  };

  const invitationText = (credentials: ConstantGroupJoinCredentials, memberName?: string) => {
    const base = formatInvitationShareMessage(credentials.groupName, credentials.inviteUrl, credentials.formattedCode);
    return memberName ? `Hi ${memberName}! 👋\n\n${base}` : base;
  };

  const openWhatsApp = (message: string, phone?: string | null) => {
    const url = new URL('https://api.whatsapp.com/send');
    const digits = phone?.replace(/\D/g, '');
    if (digits) url.searchParams.set('phone', digits.length === 10 ? '91' + digits : digits);
    url.searchParams.set('text', message);
    const anchor = document.createElement('a');
    anchor.href = url.toString();
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    setTimeout(() => {
      if (document.body.contains(anchor)) document.body.removeChild(anchor);
    }, 500);
  };

  const memberShareInProgress = useRef(false);

  const verifyShareCredentials = async (targetGroupId: string, groupName: string) => {
    if (!getCurrentGroupUser()?.providerData.some((provider) => provider.providerId === 'google.com')) {
      await signInWithGoogle();
    }
    return getConstantJoinCredentials(targetGroupId, groupName);
  };

  const loadConstantInviteCredentials = async () => {
    if (!group) return;
    setInviteLoading(true);
    setInviteError(null);
    setConstantCreds(null);
    try {
      const creds = await verifyShareCredentials(group.id, group.name);
      setConstantCreds(creds);
    } catch (err: any) {
      setInviteError(err?.message || 'Unable to load secret link and joining code.');
    } finally {
      setInviteLoading(false);
    }
  };

  const handleOpenConstantInviteModal = async () => {
    if (!group) return;
    setIsShareInviteOpen(true);
    await loadConstantInviteCredentials();
  };

  const handleCopyInviteField = async (value: string, field: 'link' | 'code') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedInviteField(field);
      showToast(field === 'link' ? 'Secret link copied!' : 'Joining code copied!', 'success');
      setTimeout(() => setCopiedInviteField((curr) => (curr === field ? null : curr)), 2000);
    } catch {
      showToast('Copy failed. Select and copy manually.', 'error');
    }
  };

  const handleShareConstantCredentials = async () => {
    if (!group || constantCreds?.groupId !== group.id) return;
    const text = invitationText(constantCreds);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({ title: `Join ${group.name} on FinSync Ji`, text });
      } else {
        openWhatsApp(text);
      }
    } catch (error) {
      const cancellation = error as { name?: string; message?: string };
      if (cancellation.name !== 'AbortError' && !/cancel/i.test(cancellation.message ?? '')) {
        showToast('Sharing failed. You can copy the link or code from this screen.', 'error');
      }
    }
  };

  const handleShareMemberInvitation = async (memberName: string, memberPhone?: string | null) => {
    if (!group || memberShareInProgress.current) return;
    memberShareInProgress.current = true;
    try {
      showToast('Verifying group invitation...', 'info');
      const credentials = await verifyShareCredentials(group.id, group.name);
      openWhatsApp(invitationText(credentials, memberName), memberPhone);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to share the group invitation.', 'error');
    } finally {
      memberShareInProgress.current = false;
    }
  };

  const [memberToRemove, setMemberToRemove] = useState<string | null>(null);
  useRegisterWebOverlay(Boolean(memberToRemove), 'group_confirm_remove_member', 'Confirm Remove Member', () => setMemberToRemove(null));

  const scopedGroupMemberIds = useMemo(() => [...new Set(group?.memberIds ?? [])], [group?.memberIds]);
  const scopedGroupMemberRecords = useMemo(
    () => scopedGroupMemberIds.map((memberId) => activeMembers.find((member) => member.uid === memberId || member.memberId === memberId)),
    [scopedGroupMemberIds, activeMembers],
  );
  const visibleGroupMemberIds = useMemo(
    () => scopedGroupMemberIds.filter((memberId) => {
      const member = activeMembers.find((candidate) => candidate.uid === memberId || candidate.memberId === memberId);
      return !member || member.status === 'active' || member.status === 'pending';
    }),
    [scopedGroupMemberIds, activeMembers],
  );
  const visibleGroupMemberRecords = visibleGroupMemberIds.map((memberId) => activeMembers.find((member) => member.uid === memberId || member.memberId === memberId));
  const joinedMemberCount = visibleGroupMemberRecords.filter((member) => !member || member.status === 'active').length;
  const pendingMemberCount = visibleGroupMemberRecords.filter((member) => member?.status === 'pending').length;
  const inactiveMemberCount = scopedGroupMemberRecords.filter((member) => member?.status === 'left' || member?.status === 'removed').length;

  const historyScrollRef = useRef<HTMLDivElement>(null);
  const [showHistoryScrollTop, setShowHistoryScrollTop] = useState(false);
  useEffect(() => {
    const node = historyScrollRef.current;
    if (!node) return;
    const onScroll = () => setShowHistoryScrollTop(node.scrollTop > 360);
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  const handleConfirmRemoveMember = async () => {
    if (!memberToRemove || !group) return;
    const mId = memberToRemove;
    if (mId === currentMemberId) {
      showToast('Cannot remove yourself from the group', 'error');
      setMemberToRemove(null);
      return;
    }
    try {
      await removeMemberFromGroup(group.id, mId);
      showToast('Member removed successfully', 'info');
    } catch (err: any) {
      showToast(`Failed to remove member: ${err?.message || 'Error'}`, 'error');
    }
    setMemberToRemove(null);
  };

  const [visibleExpenseCount, setVisibleExpenseCount] = useState(50);
  const [expenseSearch, setExpenseSearch] = useState('');
  const [expenseSort, setExpenseSort] = useState<'newest' | 'oldest' | 'highest' | 'lowest'>(() => (localStorage.getItem(`finsync:group-expense-sort:${groupUser?.uid ?? 'local'}:${groupId}`) as any) || 'newest');
  const [expenseFrom, setExpenseFrom] = useState('');
  const [expenseTo, setExpenseTo] = useState('');
  const [expenseTimeline, setExpenseTimeline] = useState<TimelineFilter>('all');
  const [expenseType, setExpenseType] = useState<GroupHistoryType | 'all'>('all');
  const [expenseMember, setExpenseMember] = useState('');

  useEffect(() => {
    setVisibleExpenseCount(50);
    setExpenseSearch('');
    setExpenseFrom('');
    setExpenseTo('');
    setExpenseTimeline('all');
    setExpenseType('all');
    setExpenseMember('');
    try { setExpenseSort((localStorage.getItem(`finsync:group-expense-sort:${groupUser?.uid ?? 'local'}:${groupId}`) as any) || 'newest'); } catch { setExpenseSort('newest'); }
  }, [groupId, groupUser?.uid]);

  const sharedExpenses = useMemo(() => activeExpenses.filter((expense) => expense.groupId === groupId), [activeExpenses, groupId]);
  const historyNeedsRecovery = expenseIngestion.recovery > 0;
  const historySyncUnresolved = expenseIngestion.temporary > 0 || expenseIngestion.listenerUnavailable;
  const hasUnverifiedHistory = historyNeedsRecovery || historySyncUnresolved;

  const thisGroupExpenses = useMemo<GroupExpense[]>(() => {
    const expenses = sharedExpenses
      .filter((expense) => !expense.isDeleted)
      .map((expense): GroupExpense => ({
        id: expense.id,
        groupId: expense.groupId,
        title: expense.title,
        totalAmount: paiseToRupees(expense.amountPaise),
        paidBy: expense.payers[0]?.uid || 'user_me',
        paidByName: expense.payers[0]?.displayName || 'Member',
        payers: expense.payers,
        date: expense.date,
        time: expense.time,
        splitType:
          expense.splitMode === 'equal'
            ? 'EQUAL'
            : expense.splitMode === 'exact'
            ? 'EXACT'
            : expense.splitMode === 'percentage'
            ? 'PERCENT'
            : expense.splitMode === 'adjustment'
            ? 'ADJUSTMENT'
            : 'SHARES',
        splits: expense.splits.map((split) => ({
          memberId: split.uid,
          amount: paiseToRupees(split.amountPaise),
          percentage: split.percentage,
          shares: split.shares,
          adjustment: split.adjustmentPaise === undefined ? undefined : paiseToRupees(split.adjustmentPaise),
        })),
        note: expense.description,
        categoryId: expense.categoryId,
        createdAt: new Date(expense.createdAt || Date.now()).toISOString(),
        syncStatus: expense.syncStatus && expense.syncStatus !== 'synced' ? 'pending' : 'synced',
      }));
    return [...expenses].sort((a, b) => b.date.localeCompare(a.date));
  }, [sharedExpenses]);

  const displayedGroupExpenses = useMemo(() => thisGroupExpenses.slice(0, visibleExpenseCount), [thisGroupExpenses, visibleExpenseCount]);
  const expenseDateRange = timelineToDateRange(expenseTimeline, expenseFrom, expenseTo);
  const filteredGroupExpenses = useMemo(() => {
    const items = thisGroupExpenses.map(exp => ({
      ...exp,
      amount: exp.totalAmount,
      type: 'expense' as const,
      searchText: `${exp.title} ${exp.note || ''} ${(exp.payers || []).map(p => p.displayName || p.uid).join(' ')} ${exp.paidByName || ''} ${exp.splits.map(s => getMemberDisplayName(s.memberId, [], userProfileName, activeMembers)).join(' ')}`,
      memberIds: [...new Set([exp.paidBy, ...(exp.payers || []).map(p => p.uid), ...exp.splits.map(s => s.memberId)].flatMap(id => [id, activeMembers.find(member => member.uid === id)?.memberId].filter(Boolean) as string[]))],
    }));
    return filterGroupHistory(items, { query: expenseSearch, ...expenseDateRange, memberId: expenseMember, type: expenseType, sort: expenseSort });
  }, [thisGroupExpenses, expenseSearch, expenseDateRange.from, expenseDateRange.to, expenseMember, expenseType, expenseSort, userProfileName, activeMembers]);
  const filteredSettlements = useMemo(() => {
    const items = activeSettlements.map(settlement => ({
      ...settlement,
      amount: paiseToRupees(settlement.amountPaise),
      type: 'settlement' as const,
      searchText: `${settlement.payerName || getMemberDisplayName(settlement.payerUID, [], userProfileName, activeMembers)} ${settlement.receiverName || getMemberDisplayName(settlement.receiverUID, [], userProfileName, activeMembers)} ${settlement.note || ''}`,
      memberIds: [settlement.payerUID, settlement.receiverUID, activeMembers.find(member => member.uid === settlement.payerUID)?.memberId, activeMembers.find(member => member.uid === settlement.receiverUID)?.memberId].filter(Boolean) as string[],
      date: settlement.date || toInputDate(new Date(settlement.createdAt || Date.now())),
    }));
    return filterGroupHistory(items, { query: expenseSearch, ...expenseDateRange, memberId: expenseMember, type: expenseType, sort: expenseSort });
  }, [activeSettlements, expenseSearch, expenseDateRange.from, expenseDateRange.to, expenseMember, expenseType, expenseSort, userProfileName, activeMembers]);
  const filteredTransactionCount = filteredGroupExpenses.length + filteredSettlements.length;
  const filteredHistoryRows = useMemo(() => {
    const rows = [
      ...filteredGroupExpenses.map((row) => ({ kind: 'expense' as const, row })),
      ...filteredSettlements.map((row) => ({ kind: 'settlement' as const, row })),
    ];
    return rows.sort((a, b) => {
      if (expenseSort === 'highest' || expenseSort === 'lowest') return expenseSort === 'highest' ? b.row.amount - a.row.amount : a.row.amount - b.row.amount;
      const date = b.row.date.localeCompare(a.row.date);
      return expenseSort === 'newest' ? date : -date;
    });
  }, [filteredGroupExpenses, filteredSettlements, expenseSort]);
  useEffect(() => { try { localStorage.setItem(`finsync:group-expense-sort:${groupUser?.uid ?? 'local'}:${groupId}`, expenseSort); } catch { /* best effort */ } }, [groupId, groupUser?.uid, expenseSort]);

  const balances = useMemo(
    () =>
      calculateGroupBalances(
        group ?? { id: groupId, memberIds: [] },
        sharedExpenses,
        [],
        userProfileName,
        activeMembers,
        activeSettlements,
        currentMemberId
      ),
    [group, groupId, sharedExpenses, userProfileName, activeMembers, activeSettlements, currentMemberId]
  );
  const { totalSpent, userNetBalance, memberBalances, suggestedSettlements, isReconciled } = balances;
  const displayTransfers = suggestedSettlements;
  const isGroupDeleted = Boolean(rawGroup?.isDeleted);
  const isSharedGroup = Boolean(rawGroup?.publicationState && rawGroup.publicationState !== 'local_only');
  const isGroupTerminal = Boolean(rawGroup?.isTerminal || (rawGroup?.deletionStatus && rawGroup.deletionStatus !== 'active'));
  const isMutationsLocked = isGroupDeleted || isGroupTerminal || Boolean(currentMemberRecord && currentMemberRecord.status !== 'active');
  const localGroupHasUnsettledBalances =
    !isReconciled ||
    suggestedSettlements.length > 0 ||
    memberBalances.some((m) => Math.abs(m.net) > 0.005);


  useEffect(() => {
    setDeletionEligibility(null);
    setEligibilityError(null);
    if (!confirmDeleteGroup || !isSharedGroup) return;
    let current = true;
    void evaluateDeletionEligibility(groupId).then(result => {
      if (current) setDeletionEligibility(result);
    }).catch((error: unknown) => {
      if (current) setEligibilityError(error instanceof Error ? error.message : 'Unable to check group eligibility.');
    });
    return () => { current = false; };
  }, [confirmDeleteGroup, evaluateDeletionEligibility, groupId, isSharedGroup, syncStatus.byGroup[groupId]?.detailedState]);

  const deletionAction = deletionEligibility?.actionType;
  const sharedDeletionLabel = deletionAction === 'leave' ? 'Leave group'
    : deletionAction === 'local_remove' ? 'Remove from this device' : 'Close group permanently';
  const closureWarning = deletionAction === 'leave'
    ? 'Your balance must be ₹0.00. Other members can continue using the group and settle their own balances.'
    : deletionAction === 'local_remove'
      ? 'Remove this group from this device. Other members keep their shared history.'
      : (deletionEligibility?.discardedBalancesCount ?? 0) > 0
        ? 'You are the last active member. Closing permanently revokes invitations and discards the remaining group obligations.'
        : 'You are the last active member. Closing permanently revokes invitations and ends the shared group.';

  const handleGroupDeletion = async () => {
    if (!group || isDeletingGroupAction) return;
    setIsDeletingGroupAction(true);
    try {
      if (isSharedGroup) {
        const eligibility = await evaluateDeletionEligibility(group.id);
        if (!eligibility.eligible || eligibility.actionType !== deletionAction ||
            eligibility.discardedBalancesCount !== deletionEligibility?.discardedBalancesCount) {
          setDeletionEligibility(eligibility);
          showToast('Group eligibility changed. Review the updated information before confirming.', 'info');
          return;
        }
        const result = await deleteGroupWithMode({ groupId: group.id, mode: 'keep_ledger' });
        showToast(result.actionType === 'leave' ? 'You left the group.'
          : result.actionType === 'terminal_close' ? 'The group was closed permanently.'
          : 'The group was removed from this device.', 'success');
      } else {
        await deleteGroup(group.id);
        showToast('Group moved to Deleted. It can be restored.', 'info');
      }
      onBack();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'The group action did not complete.', 'error');
    } finally {
      setIsDeletingGroupAction(false);
    }
  };

  const handleOpenSettleModal = (transfer: SimplifiedDebtTransfer) => {
    const phone = getMemberPhone(transfer.fromId === currentMemberId ? transfer.toId : transfer.fromId, [], activeMembers);
    setSettleModalData({
      isOpen: true,
      settlementId: `set_${crypto.randomUUID()}`,
      fromId: transfer.fromId,
      fromName: transfer.fromName,
      toId: transfer.toId,
      toName: transfer.toName,
      amount: transfer.amount,
      phone,
    });
    setDuplicatePayment({ required: false, confirmed: false });
    setSettleAmount(transfer.amount.toString());
    setSettleDate(toInputDate(new Date()));
    setSettleNote('Settle group balance');
  };

  const handleConfirmSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settleModalData || !group || settlementInFlight.current ||
        (duplicatePayment.required && !duplicatePayment.confirmed)) return;

    const parsedAmount = parseFloat(settleAmount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      showToast('Enter a valid settlement amount', 'error');
      return;
    }

    settlementInFlight.current = true;
    setIsRecordingSettlement(true);
    try {
      const review = await reviewSettlement(
        group.id,
        settleModalData.fromId,
        settleModalData.toId,
        settleAmount,
        settleDate,
      );
      if (!review.valid) {
        showToast(review.error || 'The settlement exceeds the remaining balance.', 'error');
        return;
      }
      if (review.outstandingPaise !== rupeesToPaise(settleModalData.amount)) {
        setDuplicatePayment({ required: false, confirmed: false });
        setSettleModalData({ ...settleModalData, amount: paiseToRupees(review.outstandingPaise) });
        showToast(`Outstanding changed to ${formatPaiseINR(review.outstandingPaise)}. Review and confirm again.`, 'info');
        return;
      }
      if ((review.possibleDuplicate || review.duplicateCandidates.length > 0) && !duplicatePayment.confirmed) {
        setDuplicatePayment({ required: true, confirmed: false });
        return;
      }
      await createSettlement({
        groupId: group.id,
        settlementId: settleModalData.settlementId,
        payerUID: settleModalData.fromId,
        payerName: settleModalData.fromName,
        receiverUID: settleModalData.toId,
        receiverName: settleModalData.toName,
        amountRupees: settleAmount,
        date: settleDate,
        note: settleNote.trim() || undefined,
      });

      showToast('Settlement recorded', 'success');
      setSettleModalData(null);
    } catch (err: any) {
      showToast(`Failed to record settlement: ${err?.message || 'Error'}`, 'error');
    } finally {
      settlementInFlight.current = false;
      setIsRecordingSettlement(false);
    }
  };

  const handleShareExpenseWhatsApp = (exp: GroupExpense, e: React.MouseEvent) => {
    e.stopPropagation();
    setShareModalState({ isOpen: true, expense: exp, settlement: null });
  };

  const handleShareSettlementWhatsApp = (transfer: SimplifiedDebtTransfer, e: React.MouseEvent) => {
    e.stopPropagation();
    setShareModalState({ isOpen: true, expense: null, settlement: transfer });
  };

  const handleShareGroupSummaryWhatsApp = () => {
    if (!group) return;
    try {
      const msg = generateGroupReportWhatsAppText({
        group,
        expenses: thisGroupExpenses,
        balances,
        settlementHistory: activeSettlements,
        activeMembers,
        debts: [],
        categories: SPLIT_EXPENSE_CATEGORIES,
        userProfileName,
      });
      openWhatsApp(msg);
      showToast('Opening WhatsApp with group summary...', 'success');
    } catch {
      showToast('Failed to open WhatsApp share', 'error');
    }
  };

  if (!group) {
    return (
      <div className="flex flex-col items-center justify-center h-full p-8 text-center bg-white dark:bg-slate-900">
        <p className="text-sm font-bold text-slate-500 dark:text-slate-400 mb-4">
          {isLoadingGroupDetail ? 'Loading group...' : 'Group not found or has been deleted.'}
        </p>
        {showBackButton && (
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold cursor-pointer transition-colors"
          >
            Go Back
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 overflow-hidden">
      {/* Top Header */}
      <div className="flex flex-col px-4 sm:px-6 pb-3.5 pt-3.5 border-b border-slate-100 dark:border-slate-800 shrink-0 gap-3">
        <div className="flex items-center justify-between gap-3 min-w-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            {showBackButton && (
              <button
                type="button"
                onClick={onBack}
                className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                title="Back to groups"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white truncate">
                  {group.name}
                </h2>
                {!isMutationsLocked && (
                  <button
                    type="button"
                    onClick={handleOpenEditGroup}
                    className="p-1 text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                    title="Edit group name & description"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1 font-semibold">
                  <Users className="w-3.5 h-3.5" />
                  {group.memberIds.length} members
                </span>
                {group.description && (
                  <>
                    <span>·</span>
                    <span className="truncate max-w-[200px] sm:max-w-sm">{group.description}</span>
                  </>
                )}
              </div>
            </div>
          </div>
          {!isMutationsLocked && (
            <div className="shrink-0">
              <SyncGlobeBadge
                detailedState={syncStatus.byGroup[group.id]?.detailedState}
                status={
                  syncStatus.byGroup[group.id]?.failedCount
                    ? 'failed'
                    : syncStatus.byGroup[group.id]?.pendingCount || group.syncStatus !== 'synced'
                    ? 'pending'
                    : 'synced'
                }
                onSync={() => retrySyncFailures(group.id)}
                title={
                  syncStatus.byGroup[group.id]?.detailedState !== 'conflicted' &&
                  syncStatus.byGroup[group.id]?.failedCount && syncStatus.byGroup[group.id]?.lastError
                    ? `Sync error: ${syncStatus.byGroup[group.id].lastError} (Click to retry)`
                    : undefined
                }
              />
            </div>
          )}
        </div>

        {/* Tools & Action Buttons */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          {!isMutationsLocked && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await (group.isArchived ? unarchiveGroup(group.id) : archiveGroup(group.id));
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Could not change the group archive status', 'error');
                }
              }}
              title={group.isArchived ? 'Restore / Unarchive Group' : 'Archive Group'}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer ${
                group.isArchived
                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              <span>{group.isArchived ? 'Unarchive' : 'Archive'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsReportModalOpen(true)}
            title="Generate PDF or Excel/CSV Split Report"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-2xs transition-all cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Report &amp; Export</span>
          </button>

          {!isMutationsLocked && (
            <button
              type="button"
              onClick={handleShareGroupSummaryWhatsApp}
              title="Share Group Summary on WhatsApp"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 text-xs font-bold transition-colors cursor-pointer border border-emerald-200/60 dark:border-emerald-800/60"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </button>
          )}

          {!isGroupDeleted && !isGroupTerminal && (confirmDeleteGroup ? (
            <div className="max-w-sm space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              {isSharedGroup ? (
                eligibilityError ? <p role="alert">{eligibilityError}</p> : !deletionEligibility ? <p role="status">Checking group eligibility…</p> : (
                  <>
                    <p className="font-bold">{sharedDeletionLabel}</p>
                    <p>{closureWarning}</p>
                    {deletionEligibility.reasons.length > 0 && (
                      <ul className="list-disc pl-4">{deletionEligibility.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
                    )}
                  </>
                )
              ) : <p>{localGroupHasUnsettledBalances ? 'Settle outstanding balances before deleting this unpublished group.' : 'Delete this unpublished group? It can be restored.'}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={handleGroupDeletion}
                  disabled={isDeletingGroupAction || (isSharedGroup ? !deletionEligibility?.eligible : localGroupHasUnsettledBalances)}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 font-bold text-white disabled:opacity-50">
                  {isDeletingGroupAction ? 'Working…' : isSharedGroup ? (deletionAction ? sharedDeletionLabel : 'Continue') : 'Delete group'}
                </button>
                <button type="button" disabled={isDeletingGroupAction} onClick={() => setConfirmDeleteGroup(false)} className="px-2 py-1">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmDeleteGroup(true)}
              title={isSharedGroup ? 'Leave or close shared group' : 'Delete unpublished group'}
              className="p-2 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40">
              <Trash2 className="w-4 h-4" />
            </button>
          ))}
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div ref={historyScrollRef} className="relative flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 pb-24">
        {isGroupDeleted && (
          <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <h4 className="text-xs sm:text-sm font-bold text-rose-900 dark:text-rose-200">
                  Group Deleted
                  {rawGroup?.deletedByName ? ` by ${rawGroup.deletedByName}` : ''}
                  {rawGroup?.deletedAt ? ` on ${new Date(rawGroup.deletedAt).toLocaleDateString()}` : ''}
                </h4>
                <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5 leading-relaxed">
                  Restore this group to return it to your active group list, or remove its local history from this browser.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isRestoringGroup || isDeletingGroupAction}
                onClick={async () => {
                  setIsRestoringGroup(true);
                  try {
                    await restoreGroup(group.id);
                    showToast(`"${group.name}" restored to your group list`, 'success');
                  } catch (err: any) {
                    showToast(err?.message || 'Failed to restore group', 'error');
                  } finally {
                    setIsRestoringGroup(false);
                  }
                }}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                {isRestoringGroup ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                <span>Restore Group</span>
              </button>

              {confirmHardDeleteDetail ? (
                <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-xl border border-rose-300 dark:border-rose-800">
                  <span className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                    Remove this group&apos;s local history from this device?
                  </span>
                  <button
                    type="button"
                    disabled={isDeletingGroupAction}
                    onClick={async () => {
                      setIsDeletingGroupAction(true);
                      try {
                        await hardDeleteGroupPermanently(group.id);
                        showToast(`Removed "${group.name}" from this device`, 'info');
                        onBack();
                      } catch (err: any) {
                        showToast(err?.message || 'Failed to delete group permanently', 'error');
                      } finally {
                        setIsDeletingGroupAction(false);
                      }
                    }}
                    className="px-2.5 py-1 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold rounded-lg text-[11px] cursor-pointer"
                  >
                    Delete Forever
                  </button>
                  <button
                    type="button"
                    disabled={isDeletingGroupAction}
                    onClick={() => setConfirmHardDeleteDetail(false)}
                    className="px-2 py-1 text-[11px] font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isRestoringGroup || isDeletingGroupAction}
                  onClick={() => setConfirmHardDeleteDetail(true)}
                  className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Permanently</span>
                </button>
              )}
            </div>
          </div>
        )}

        {financialConflicts.map((conflict) => {
          const local = conflict.localValue as { entity?: Expense; expense?: Expense };
          const draft = local.entity ?? local.expense ?? (conflict.localValue as Settlement);
          return (
            <section key={conflict.id} className="rounded-xl border border-amber-200 p-3 text-sm dark:border-amber-800">
              <p className="font-semibold">Shared version applied</p>
              <p>
                Your {conflict.entityKind} draft: {'title' in draft ? draft.title : draft.status}, {formatPaiseINR(draft.amountPaise)}
                {draft.deletedAt !== undefined ? ' (delete)' : ''}
              </p>
              <div className="mt-2 flex gap-4">
                <button type="button" className="underline cursor-pointer" onClick={() => void reviewConflict(conflict.id, false)}>
                  Keep shared version
                </button>
                <button type="button" className="underline cursor-pointer" onClick={() => void reviewConflict(conflict.id, true)}>
                  Reapply draft
                </button>
              </div>
            </section>
          );
        })}

        {/* Summary Card */}
        <div className="p-4 sm:p-5 rounded-3xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Group Spent</p>
              <p className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                {formatINR(totalSpent)}
              </p>
            </div>

            <div className="text-right">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Your Net Balance</p>
              {userNetBalance > 0 ? (
                <div>
                  <p className="text-xl sm:text-2xl font-black text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                    +{formatINR(userNetBalance)}
                  </p>
                  <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">Others owe you</p>
                </div>
              ) : userNetBalance < 0 ? (
                <div>
                  <p className="text-xl sm:text-2xl font-black text-rose-600 dark:text-rose-400 tabular-nums mt-0.5">
                    -{formatINR(Math.abs(userNetBalance))}
                  </p>
                  <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">You owe group</p>
                </div>
              ) : (
                <div>
                  <p className="text-xl sm:text-2xl font-black text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">₹0.00</p>
                  <p className="text-[11px] font-semibold text-slate-500">Settled up</p>
                </div>
              )}
            </div>
          </div>

          <div className="pt-2.5 border-t border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
              Detailed group audit, individual shares &amp; settlement instructions
            </span>
            <button
              type="button"
              onClick={() => setIsReportModalOpen(true)}
              className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-500 flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-900 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xs transition-all"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Generate PDF / Excel Report</span>
            </button>
          </div>
        </div>

        {/* Primary Add Expense Card */}
        {!isMutationsLocked && (
          <div className="p-3.5 sm:p-4 rounded-2xl bg-teal-50/80 dark:bg-teal-950/40 border border-teal-200/80 dark:border-teal-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-teal-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                <Receipt className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                  Log Expense for {group.name}
                </h4>
                <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
                  Record single or multi-payer shared bills with custom splits
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingExpense(null);
                setIsAddExpenseOpen(true);
              }}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-teal-600 hover:bg-teal-500 active:scale-95 text-white text-xs sm:text-sm font-bold rounded-xl shadow-md shadow-teal-600/20 transition-all shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Add Group Expense</span>
            </button>
          </div>
        )}

        {/* Group Members */}
        <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-slate-500" />
              <span>Group Members ({visibleGroupMemberIds.length})</span>
            </span>
            {!isMutationsLocked && (
              <div className="flex flex-wrap items-center gap-1.5">
                {isSharedGroup && groupUser?.uid && groupUser.uid !== 'user_me' && activeMembers.some(m => m.role !== 'admin') && (
                  <button
                    type="button"
                    onClick={() => {
                      const eligibleSource = activeMembers.find(m => m.role !== 'admin' && m.status !== 'removed' && m.status !== 'left');
                      setIdentityMode('transfer');
                      setIdentitySourceId(eligibleSource?.memberId || '');
                      setIdentityTargetId('');
                      setIdentityTargetEmail('');
                      setIsIdentityModalOpen(true);
                    }}
                    className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 flex items-center gap-1 cursor-pointer bg-indigo-50 dark:bg-indigo-950/40 px-2.5 py-1 rounded-xl border border-indigo-200/60 dark:border-indigo-800/60 transition-colors"
                    title="Correct mislinked Google account or swap two member slots"
                  >
                    <UserCog className="w-3.5 h-3.5" />
                    <span>Correct Linking</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleOpenConstantInviteModal}
                  className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-500 flex items-center gap-1.5 cursor-pointer bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 rounded-xl border border-emerald-200/60 dark:border-emerald-800/60 transition-colors"
                  title="Share constant secret link & joining code"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Secret Link &amp; Code</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsAddMemberOpen(true)}
                  className="text-xs font-bold text-slate-700 dark:text-slate-300 hover:text-slate-900 flex items-center gap-1.5 cursor-pointer bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 transition-colors"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Add Member</span>
                </button>
              </div>
            )}
          </div>

          {identityCorrectionRequests.filter(r => r.status === 'pending' || r.status === 'approved').length > 0 && (
            <div className="space-y-2">
              {identityCorrectionRequests
                .filter(r => r.status === 'pending' || r.status === 'approved')
                .map((req) => {
                  const actorUid = groupUser?.uid || '';
                  const actorEmail = groupUser?.email?.trim().toLowerCase() || '';
                  const alreadyApproved = Boolean(actorUid && req.approvedByUids?.includes(actorUid));
                  const isRecipient = req.mode !== 'swap' && actorEmail && actorEmail === req.targetEmail.toLowerCase();
                  const canConfirm = Boolean(
                    actorUid &&
                    actorUid !== 'user_me' &&
                    (isRecipient ||
                      (!alreadyApproved &&
                        (isOwner || actorUid === req.sourceUid || actorUid === req.targetUid))),
                  );
                  const canCancel = Boolean(
                    actorUid &&
                    actorUid !== 'user_me' &&
                    (isOwner || actorUid === req.requestedByUid || actorUid === req.sourceUid || isRecipient),
                  );
                  return (
                    <div
                      key={req.id}
                      className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-indigo-950 dark:text-indigo-100 flex items-center gap-1.5">
                          <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <span>
                            {req.mode === 'swap'
                              ? `Swap accounts: ${req.sourceDisplayName} ↔ ${req.targetDisplayName || 'Member'}`
                              : `Transfer "${req.sourceDisplayName}" to ${req.targetEmail}`}
                          </span>
                        </p>
                        <p className="text-[11px] text-indigo-700 dark:text-indigo-300 mt-0.5">
                          {req.status === 'approved'
                            ? 'Approved — waiting for target recipient confirmation'
                            : 'Pending required confirmation'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {canConfirm && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const res = await confirmIdentityCorrection(group.id, req.id);
                                showToast(
                                  res.status === 'completed'
                                    ? 'Identity correction completed!'
                                    : 'Approval recorded. Waiting for remaining participant.',
                                  'success',
                                );
                              } catch (err: any) {
                                showToast(err?.message || 'Failed to confirm identity correction', 'error');
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[11px] cursor-pointer"
                          >
                            {isRecipient ? 'Accept & Link' : 'Approve'}
                          </button>
                        )}
                        {canCancel && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await cancelIdentityCorrection(
                                  group.id,
                                  req.id,
                                  actorUid === req.requestedByUid ? 'cancelled' : 'rejected',
                                );
                                showToast('Identity correction closed', 'info');
                              } catch (err: any) {
                                showToast(err?.message || 'Failed to cancel request', 'error');
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 font-semibold text-[11px] cursor-pointer"
                          >
                            {actorUid === req.requestedByUid ? 'Cancel' : 'Reject'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="flex -space-x-1.5">
                {visibleGroupMemberIds.slice(0, 5).map((mId) => {
                  const name = getMemberDisplayName(mId, [], userProfileName, activeMembers);
                  const member = activeMembers.find((m) => m.uid === mId || m.memberId === mId);
                  return <span key={mId} title={name} className={`w-6 h-6 rounded-full border-2 border-white dark:border-slate-900 flex items-center justify-center text-[10px] font-black text-white ${member?.status === 'pending' ? 'bg-amber-500' : 'bg-slate-500'}`}>{name[0]?.toUpperCase() || 'M'}</span>;
                })}
              </div>
              {visibleGroupMemberIds.length > 5 && <span className="text-[11px] font-bold text-slate-500">+{visibleGroupMemberIds.length - 5}</span>}
              <span className="text-[11px] text-slate-500 truncate">{joinedMemberCount} joined · {pendingMemberCount} not joined{inactiveMemberCount > 0 ? ` · ${inactiveMemberCount} inactive` : ''}</span>
            </div>
            <button type="button" onClick={() => setMembersExpanded((value) => !value)} className="shrink-0 min-h-[36px] px-2 rounded-lg text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 cursor-pointer" aria-expanded={membersExpanded}>
              {membersExpanded ? 'Hide members' : 'View all'}
            </button>
          </div>

          {membersExpanded && <div className="max-h-64 overflow-y-auto pr-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {scopedGroupMemberIds.map((mId) => {
              const name = getMemberDisplayName(mId, [], userProfileName, activeMembers);
              const phone = getMemberPhone(mId, [], activeMembers);
              const activeMem = activeMembers.find((m) => m.uid === mId || m.memberId === mId);
              const isPending = activeMem?.status === 'pending';
              const isRemoved = activeMem?.status === 'removed';
              const isLeft = activeMem?.status === 'left';
              const isMe = mId === currentMemberId;
              return (
                <div
                  key={mId}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                    isMe
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                      : isPending
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black text-white shrink-0 ${
                      isMe ? 'bg-emerald-600' : isPending ? 'bg-amber-500' : 'bg-slate-500'
                    }`}
                  >
                    {name[0]?.toUpperCase() || 'M'}
                  </div>
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate max-w-[140px] font-bold">{name}</span>
                      {(isRemoved || isLeft) && <span className="text-[10px] text-slate-500">{isLeft ? 'Left' : 'Removed'}</span>}
                      {isPending && (
                        <span className="text-[10px] text-amber-700 dark:text-amber-300 font-bold">· Pending</span>
                      )}
                    </div>
                    {phone && <span className="text-[10px] text-slate-400 font-mono tracking-tight">{phone}</span>}
                  </div>
                  {!isMutationsLocked && isPending && (
                    <button
                      type="button"
                      onClick={() => handleShareMemberInvitation(name, phone)}
                      className="p-1 text-amber-600 hover:text-amber-700 dark:text-amber-400 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors cursor-pointer shrink-0 flex items-center gap-1 text-[10px] font-bold"
                      title={`Send invitation link to ${name}`}
                    >
                      <Share2 className="w-3 h-3" />
                      <span>Invite</span>
                    </button>
                  )}
                  {!isMutationsLocked && (isRemoved || isLeft) && (
                    <button
                      type="button"
                      onClick={() => setReinviteTarget({ memberId: mId, displayName: name, email: activeMem?.email || '' })}
                      className="p-1 text-indigo-600 dark:text-indigo-400 rounded-lg hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition-colors cursor-pointer shrink-0 flex items-center gap-1 text-[10px] font-bold"
                      title={`Re-invite ${name}`}
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Re-invite</span>
                    </button>
                  )}
                  {!isMutationsLocked && !isMe && !isRemoved && !isLeft && (
                    <button
                      type="button"
                      onClick={() => setMemberToRemove(mId)}
                      className="ml-0.5 p-0.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded-full hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer shrink-0"
                      title={`Remove ${name} from group`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          </div>}
        </div>

        {/* Segmented Tabs */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-2xl text-xs font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab('transactions')}
            className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'transactions'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs font-bold'
                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
            }`}
          >
            <Receipt className="w-3.5 h-3.5" />
            <span>Transactions ({thisGroupExpenses.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('balances')}
            className={`py-2 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeTab === 'balances'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs font-bold'
                : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-300'
            }`}
          >
            <Scale className="w-3.5 h-3.5" />
            <span>Balances &amp; Settle Up ({displayTransfers.length})</span>
          </button>
        </div>

        {!isLoadingGroupDetail && (historyNeedsRecovery || historySyncUnresolved) && (
          <div role="status" className="text-xs text-amber-700 dark:text-amber-400">
            {historySyncUnresolved && <p>Expense history sync is incomplete. Some records may still be waiting to download.</p>}
            {historyNeedsRecovery && <p>Some expenses need recovery before they can be included in transactions and balances.</p>}
          </div>
        )}

        {/* TAB 1: TRANSACTIONS */}
        {activeTab === 'transactions' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <TransactionHistoryControls
                query={expenseSearch}
                onQueryChange={setExpenseSearch}
                filters={{ timeline: expenseTimeline, from: expenseFrom, to: expenseTo, type: expenseType, memberId: expenseMember }}
                onFiltersChange={(next) => {
                  if (next.timeline !== undefined) setExpenseTimeline(next.timeline);
                  if (next.from !== undefined) setExpenseFrom(next.from);
                  if (next.to !== undefined) setExpenseTo(next.to);
                  if (next.type !== undefined) setExpenseType(next.type as typeof expenseType);
                  if (next.memberId !== undefined) setExpenseMember(next.memberId);
                }}
                onReset={() => { setExpenseSearch(''); setExpenseFrom(''); setExpenseTo(''); setExpenseTimeline('all'); setExpenseMember(''); setExpenseType('all'); setExpenseSort('newest'); }}
                typeOptions={[{ id: 'all', label: 'All Types' }, { id: 'expense', label: 'Expenses' }, { id: 'settlement', label: 'Settlements' }]}
                memberOptions={scopedGroupMemberIds.map((memberId) => ({ id: memberId, label: getMemberDisplayName(memberId, [], userProfileName, activeMembers) }))}
                sort={expenseSort}
                onSortChange={setExpenseSort}
                filteredCount={filteredTransactionCount}
                totalCount={thisGroupExpenses.length + activeSettlements.length}
                datePickerComponent={MaterialDatePickerDialog}
              />
            </div>
            {thisGroupExpenses.length + activeSettlements.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
                <Receipt className="w-8 h-8 text-slate-400 mx-auto mb-2 opacity-50" />
                <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                  {isLoadingGroupDetail
                    ? 'Loading expenses...'
                    : hasUnverifiedHistory
                    ? 'No verified expenses available'
                    : 'No expenses recorded yet'}
                </p>
                <p className="text-xs text-slate-500 mt-1">Click &quot;Add Group Expense&quot; to split your first bill</p>
              </div>
            ) : filteredTransactionCount === 0 ? <div className="p-8 text-center text-xs text-slate-500">No transactions match these filters. <button type="button" onClick={() => { setExpenseSearch(''); setExpenseFrom(''); setExpenseTo(''); setExpenseTimeline('all'); setExpenseMember(''); setExpenseType('all'); setExpenseSort('newest'); }} className="font-bold text-emerald-600 dark:text-emerald-400 hover:underline">Clear filters</button></div> : (
              filteredHistoryRows.slice(0, visibleExpenseCount).map((item, index, rows) => {
                if (item.kind === 'settlement') {
                  const settlement = item.row;
                  return <React.Fragment key={settlement.id}>
                    {expenseSort === 'newest' || expenseSort === 'oldest' ? (index === 0 || rows[index - 1].row.date !== settlement.date) && <div className="sticky top-0 z-10 py-1.5 px-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-white/95 dark:bg-slate-900/95 backdrop-blur">{formatDate(settlement.date)}</div> : null}
                    <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"><div className="min-w-0"><p className="text-xs font-bold text-slate-900 dark:text-white truncate">{getMemberDisplayName(settlement.payerUID, [], userProfileName, activeMembers)} → {getMemberDisplayName(settlement.receiverUID, [], userProfileName, activeMembers)}</p><p className="text-[11px] text-slate-500">Settlement · {formatDate(settlement.date)}{settlement.note ? ` · ${settlement.note}` : ''}</p></div><span className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">{formatPaiseINR(settlement.amountPaise)}</span></div>
                  </React.Fragment>;
                }
                const exp = item.row;
                const payerName = exp.payers?.length
                  ? exp.payers.map((payer) => payer.displayName).join(', ')
                  : getMemberDisplayName(exp.paidBy, [], userProfileName, activeMembers);
                const mySplits = exp.splits.filter((split) => resolveLegacyMember(split.memberId) === currentMemberId);
                const mySharePaise = mySplits.reduce((sum, split) => sum + rupeesToPaise(split.amount), 0);
                const myPaidPaise = exp.payers
                  ? exp.payers.reduce((sum, payer) => sum + (resolveMember(payer.uid) === currentMemberId ? payer.amountPaise : 0), 0)
                  : resolveLegacyMember(exp.paidBy) === currentMemberId
                  ? rupeesToPaise(exp.totalAmount)
                  : 0;
                const myNetPaise = myPaidPaise - mySharePaise;

                return (
                  <React.Fragment key={exp.id}>
                  {expenseSort === 'newest' || expenseSort === 'oldest' ? (index === 0 || rows[index - 1].row.date !== exp.date) && <div className="sticky top-0 z-10 py-1.5 px-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-white/95 dark:bg-slate-900/95 backdrop-blur">{formatDate(exp.date)}</div> : null}
                  <div
                    onClick={() => setSelectedExpenseForView(exp)}
                    className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/40 transition-all flex items-center justify-between gap-3 cursor-pointer shadow-xs"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="w-10 h-10 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-300 font-bold text-xs shrink-0">
                        {payerName[0]?.toUpperCase() || 'E'}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{exp.title}</p>
                        <p className="text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                          <span>
                            Paid by <strong className="font-semibold text-slate-700 dark:text-slate-300">{payerName}</strong>
                          </span>
                          <span>·</span>
                          <span>{formatDate(exp.date)}</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <p className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                          {formatINR(exp.totalAmount)}
                        </p>
                        {mySplits.length > 0 || myPaidPaise > 0 ? (
                          <p
                            className={`text-[11px] font-bold tabular-nums ${
                              myNetPaise > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {myNetPaise > 0 ? `You lent ${formatPaiseINR(myNetPaise)}` : `Your share ${formatPaiseINR(mySharePaise)}`}
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-400">Not involved</p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <SyncGlobeBadge
                          status={
                            exp.syncStatus === 'synced'
                              ? 'synced'
                              : syncStatus.byGroup[group.id]?.failedCount
                              ? 'failed'
                              : 'pending'
                          }
                          onSync={() => retrySyncFailures(group.id)}
                        />
                        <button
                          type="button"
                          onClick={(e) => handleShareExpenseWhatsApp(exp, e)}
                          title="Share on WhatsApp"
                          className="p-2 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded-xl transition-colors cursor-pointer"
                        >
                          <Share2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                  </React.Fragment>
                );
              })
            )}

            {filteredHistoryRows.length > visibleExpenseCount && (
              <div className="text-center pt-2 pb-1">
                <button
                  type="button"
                  onClick={() => setVisibleExpenseCount((prev) => prev + 50)}
                  className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-2xl text-xs font-bold transition-all shadow-2xs cursor-pointer"
                >
                  Load More Transactions ({visibleExpenseCount} of {filteredHistoryRows.length})
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: BALANCES & SETTLE UP */}
        {activeTab === 'balances' && (
          <div className="space-y-4">
            <div className="p-3.5 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-2">
              <p className="text-xs font-bold text-slate-700 dark:text-slate-300">Member Net Positions</p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {memberBalances.map((m) => (
                  <div
                    key={m.memberId}
                    className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                  >
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {m.memberName} {m.memberId === currentMemberId ? '(You)' : ''}
                    </p>
                    <p
                      className={`text-xs font-black tabular-nums mt-0.5 ${
                        m.net > 0 ? 'text-emerald-600 dark:text-emerald-400' : m.net < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'
                      }`}
                    >
                      {m.net > 0 ? `+${formatINR(m.net)}` : m.net < 0 ? `-${formatINR(Math.abs(m.net))}` : '₹0.00'}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Suggested settlements
                </p>
                <span className="text-[11px] text-slate-400">
                  {displayTransfers.length} transaction{displayTransfers.length !== 1 ? 's' : ''} to settle
                </span>
              </div>

              {displayTransfers.length === 0 ? (
                <div className="p-6 text-center rounded-2xl bg-emerald-50/40 dark:bg-emerald-950/20 border border-emerald-500/20 text-emerald-800 dark:text-emerald-300 space-y-1">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-1" />
                  <p className="text-sm font-bold">{isReconciled ? 'All balances are completely settled!' : 'Group balances do not reconcile'}</p>
                  <p className="text-xs text-emerald-600 dark:text-emerald-400">
                    {isReconciled ? 'Nobody in this group owes anything.' : 'Check that older expenses have matching payer and split totals.'}
                  </p>
                </div>
              ) : (
                displayTransfers.map((trans, idx) => {
                  const isUserInvolved = trans.fromId === currentMemberId || trans.toId === currentMemberId;
                  const userIsDebtor = trans.fromId === currentMemberId;

                  return (
                    <div
                      key={`${trans.fromId}_${trans.toId}_${idx}`}
                      className={`p-3.5 rounded-2xl border transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        isUserInvolved
                          ? 'bg-white dark:bg-slate-900 border-emerald-500/30 dark:border-emerald-500/20 shadow-xs'
                          : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-slate-900 dark:text-white">{trans.fromName}</span>
                            <span className="text-xs text-slate-400">owes</span>
                            <span className="text-xs font-bold text-slate-900 dark:text-white">{trans.toName}</span>
                          </div>
                          {isUserInvolved && (
                            <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
                              {userIsDebtor ? 'You need to pay' : 'You are receiving this'}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                        <span className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                          {formatINR(trans.amount)}
                        </span>

                        {!isMutationsLocked && (
                          <div className="flex items-center gap-1.5">
                            {canRecordSettlement && isUserInvolved && (
                              <button
                                type="button"
                                onClick={() => handleOpenSettleModal(trans)}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 shadow-xs transition-colors cursor-pointer"
                              >
                                <span>Settle Up</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={(e) => handleShareSettlementWhatsApp(trans, e)}
                              title="Send WhatsApp Reminder"
                              className="p-1.5 text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <MessageCircle className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {activeSettlements.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-300">Recorded Settlements</p>
                  <span className="text-[11px] text-slate-400">Synced across group members</span>
                </div>
                <div className="space-y-2">
                  {[...activeSettlements]
                    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
                    .map((s) => {
                      const payerName =
                        s.payerName || getMemberDisplayName(s.payerUID, [], userProfileName, activeMembers);
                      const receiverName =
                        s.receiverName || getMemberDisplayName(s.receiverUID, [], userProfileName, activeMembers);
                      const displayDate = s.date || toInputDate(new Date(s.createdAt || Date.now()));
                      const isConfirming = confirmDeleteSettlementId === s.id;

                      return (
                        <div
                          key={s.id}
                          className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {payerName} → {receiverName}
                            </p>
                            <p className="text-[11px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                              <span>{formatDate(displayDate)}</span>
                              <span className="capitalize">{s.status}</span>
                              {s.classification === 'non_cash_adjustment' && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-extrabold bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60">
                                  Non-cash Adjustment
                                </span>
                              )}
                              {s.note && (
                                <>
                                  <span>·</span>
                                  <span className="truncate max-w-[200px]">{s.note}</span>
                                </>
                              )}
                            </p>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                            <span className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                              {formatPaiseINR(s.amountPaise)}
                            </span>

                            {!isMutationsLocked &&
                              canRecordSettlement &&
                              (s.payerUID === currentMemberId || s.receiverUID === currentMemberId) &&
                              (isConfirming ? (
                                <div className="flex items-center gap-1 bg-rose-50 dark:bg-rose-950/40 px-2 py-1 rounded-xl border border-rose-200 dark:border-rose-900/60">
                                  <button
                                    type="button"
                                    disabled={isDeletingSettlement}
                                    onClick={async () => {
                                      setIsDeletingSettlement(true);
                                      try {
                                        await deleteSettlement(group.id, s.id);
                                        showToast('Shared settlement deleted', 'success');
                                        setConfirmDeleteSettlementId(null);
                                      } catch (err: any) {
                                        showToast(`Failed to delete settlement: ${err?.message || 'Error'}`, 'error');
                                      } finally {
                                        setIsDeletingSettlement(false);
                                      }
                                    }}
                                    className="px-2 py-0.5 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold rounded-lg text-[10px] cursor-pointer"
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeletingSettlement}
                                    onClick={() => setConfirmDeleteSettlementId(null)}
                                    className="px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSettlementId(s.id)}
                                  title="Delete settlement"
                                  className="p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              ))}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {showHistoryScrollTop && <button type="button" onClick={() => historyScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })} className="fixed right-4 bottom-[calc(5rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] z-30 w-10 h-10 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg flex items-center justify-center" aria-label="Scroll to top" title="Scroll to top"><ArrowUp className="w-4 h-4" /></button>}

      {/* Bottom CTA */}
      {!isMutationsLocked && (
        <div className="pt-3 pb-4 px-4 border-t border-slate-100 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shrink-0 z-20 shadow-lg">
          <button
            type="button"
            onClick={() => {
              setEditingExpense(null);
              setIsAddExpenseOpen(true);
            }}
            className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm flex items-center justify-center gap-2 shadow-xl shadow-emerald-600/20 active:scale-[0.99] transition-all cursor-pointer"
          >
            <Plus className="w-5 h-5 stroke-[2.5]" />
            <span>Add Group Expense</span>
          </button>
        </div>
      )}

      {/* Settle Up Modal */}
      {settleModalData && (
        <div className="fixed inset-0 z-60 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Settle Balance</h3>
                <p className="text-xs text-slate-500">
                  {settleModalData.fromName} → {settleModalData.toName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSettleModalData(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmSettle} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Settlement Amount (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  inputMode="decimal"
                  required
                  min="0.01"
                  value={settleAmount}
                  disabled={isRecordingSettlement}
                  onChange={(event) => {
                    setSettleAmount(event.target.value);
                    setDuplicatePayment({ required: false, confirmed: false });
                  }}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 rounded-xl text-lg font-bold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 focus:outline-hidden tabular-nums"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Date</label>
                  <input
                    type="date"
                    value={settleDate}
                    disabled={isRecordingSettlement}
                    onChange={(event) => {
                      setSettleDate(event.target.value);
                      setDuplicatePayment({ required: false, confirmed: false });
                    }}
                    className="w-full px-3 py-1.5 bg-slate-50 dark:bg-slate-800 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Note</label>
                  <input
                    type="text"
                    value={settleNote}
                    onChange={(e) => setSettleNote(e.target.value)}
                    placeholder="e.g. UPI / Cash"
                    className="w-full px-3 py-1.5 bg-slate-50 dark:bg-slate-800 rounded-xl text-xs font-semibold text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700"
                  />
                </div>
              </div>

              {duplicatePayment.required && (
                <label className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                  <input type="checkbox" checked={duplicatePayment.confirmed}
                    onChange={event => setDuplicatePayment({ required: true, confirmed: event.target.checked })} />
                  <span>A confirmed payment has the same parties, amount, and date. I confirm this is a distinct payment.</span>
                </label>
              )}

              <div className="pt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => setSettleModalData(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRecordingSettlement || (duplicatePayment.required && !duplicatePayment.confirmed)}
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                >
                  Confirm Settle Up
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Selected Expense Detail Modal */}
      {selectedExpenseForView && (
        <div className="fixed inset-0 z-60 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">{selectedExpenseForView.title}</h3>
                <p className="text-xs text-slate-500">{formatDate(selectedExpenseForView.date)}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedExpenseForView(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-2xl space-y-2 text-xs">
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Total Bill Amount:</span>
                <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatINR(selectedExpenseForView.totalAmount)}
                </span>
              </div>
              <div className="flex justify-between items-start gap-2">
                <span className="text-slate-500 shrink-0">Paid by:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right">
                  {selectedExpenseForView.payers && selectedExpenseForView.payers.length > 1
                    ? selectedExpenseForView.payers
                        .map(
                          (p) =>
                            `${p.displayName || getMemberDisplayName(p.uid, [], userProfileName, activeMembers)} (${formatPaiseINR(p.amountPaise)})`
                        )
                        .join(', ')
                    : getMemberDisplayName(selectedExpenseForView.paidBy, [], userProfileName, activeMembers)}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Split Method:</span>
                <span className="font-bold text-slate-700 dark:text-slate-300 uppercase">
                  {selectedExpenseForView.splitType}
                </span>
              </div>
              {selectedExpenseForView.note && (
                <div className="pt-1 border-t border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400">
                  Note: {selectedExpenseForView.note}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-bold text-slate-600 dark:text-slate-400">Member Breakdown:</p>
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {selectedExpenseForView.splits.map((s) => (
                  <div key={s.memberId} className="flex justify-between text-xs py-1 px-2 rounded-lg bg-slate-50 dark:bg-slate-800/40">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {getMemberDisplayName(s.memberId, [], userProfileName, activeMembers)}
                    </span>
                    <span className="font-bold tabular-nums text-slate-900 dark:text-white">{formatINR(s.amount)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-2">
              {confirmDeleteExpense ? (
                <div className="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 animate-in fade-in">
                  <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">Delete this expense?</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await deleteExpense(group.id, selectedExpenseForView.id);
                          showToast('Shared expense deleted', 'success');
                          setSelectedExpenseForView(null);
                          setConfirmDeleteExpense(false);
                        } catch (error) {
                          showToast(error instanceof Error ? error.message : 'Failed to delete expense', 'error');
                        }
                      }}
                      className="px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-xl text-xs active:scale-95 transition-all shadow-xs cursor-pointer"
                    >
                      Yes, Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteExpense(false)}
                      className="px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : !isMutationsLocked ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => handleShareExpenseWhatsApp(selectedExpenseForView, e)}
                    className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>WhatsApp</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingExpense(selectedExpenseForView);
                      setSelectedExpenseForView(null);
                      setIsAddExpenseOpen(true);
                    }}
                    className="py-2.5 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                  {canDeleteExpense && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteExpense(true)}
                      className="py-2.5 px-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 font-bold text-xs hover:bg-rose-100 flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Edit Group Details Modal */}
      {isEditGroupOpen && (
        <div
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setIsEditGroupOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Edit Group Details</h3>
              <button
                type="button"
                onClick={() => setIsEditGroupOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditGroup} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Group Name *</label>
                <input
                  type="text"
                  required
                  value={editGroupName}
                  onChange={(e) => setEditGroupName(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Description</label>
                <input
                  type="text"
                  value={editGroupDescription}
                  onChange={(e) => setEditGroupDescription(e.target.value)}
                  placeholder="Optional group description"
                  className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsEditGroupOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!editGroupName.trim() || isSavingGroupEdit}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl cursor-pointer"
                >
                  {isSavingGroupEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Group Expense Modal */}
      <AddGroupExpenseModal
        isOpen={isAddExpenseOpen}
        onClose={() => {
          setIsAddExpenseOpen(false);
          setEditingExpense(null);
        }}
        group={group}
        existingExpense={editingExpense}
      />

      {/* Add Member Modal */}
      {isAddMemberOpen && (
        <div
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setIsAddMemberOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <UserPlus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">Add Member to Group</h3>
                  <p className="text-[11px] text-slate-400">Add to {group.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAddMemberOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddMember} className="space-y-3">
              <label className="block space-y-1 text-xs font-semibold text-slate-700 dark:text-slate-300">
                Member Gmail address (optional)
                <input type="email" value={newMemberEmail} onChange={event => setNewMemberEmail(event.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
              </label>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Member Name</label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                  placeholder="e.g. Rahul, Priya, Vikram"
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Phone Number / UPI (Optional)
                </label>
                <input
                  type="text"
                  value={newMemberPhone}
                  onChange={(e) => setNewMemberPhone(e.target.value)}
                  placeholder="e.g. 9876543210"
                  className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddMemberOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newMemberName.trim() || isAddingMember}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl shadow-md transition-all active:scale-95 cursor-pointer flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Add Member</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Remove Member Confirmation */}
      {memberToRemove && (
        <div className="fixed inset-0 z-70 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <UserPlus className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Remove Member?</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Remove{' '}
                <strong className="text-slate-700 dark:text-slate-200">
                  {getMemberDisplayName(memberToRemove, [], userProfileName, activeMembers)}
                </strong>{' '}
                from this group?
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMemberToRemove(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRemoveMember}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer"
              >
                Yes, Remove
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Re-invite Departed / Removed Member Modal */}
      {reinviteTarget && !isMutationsLocked && (
        <div
          className="fixed inset-0 z-70 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setReinviteTarget(null)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Re-invite {reinviteTarget.displayName}
              </h3>
              <button
                type="button"
                onClick={() => setReinviteTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Restores this historical member slot to pending so the user can rejoin via your shared secret link, joining code, or optional Gmail invite while keeping past balances intact.
            </p>
            <div className="space-y-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Display Name</label>
                <input
                  type="text"
                  value={reinviteTarget.displayName}
                  onChange={(e) => setReinviteTarget(prev => prev ? { ...prev, displayName: e.target.value } : null)}
                  className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Verified Gmail Address (Recommended)</label>
                <input
                  type="email"
                  value={reinviteTarget.email}
                  onChange={(e) => setReinviteTarget(prev => prev ? { ...prev, email: e.target.value } : null)}
                  placeholder="member@gmail.com (required for shared link/code matching)"
                  className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                />
                {!reinviteTarget.email.trim() && (
                  <p className="text-[10px] text-amber-700 dark:text-amber-300 mt-1 leading-snug">
                    Include their verified Gmail so they receive a direct invite and can match this slot when opening your shared secret link or joining code.
                  </p>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReinviteTarget(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-500"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isReinviting}
                onClick={async () => {
                  if (isReinviting) return;
                  const trimmed = reinviteTarget.email.trim().toLowerCase();
                  if (trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
                    showToast('Enter a valid Gmail address or leave email blank.', 'error');
                    return;
                  }
                  setIsReinviting(true);
                  try {
                    await reinviteMember(group.id, reinviteTarget.memberId, {
                      email: trimmed || null,
                      displayName: reinviteTarget.displayName.trim() || undefined,
                    });
                    showToast(
                      trimmed
                        ? `Re-invite queued for ${trimmed}`
                        : `${reinviteTarget.displayName} reopened to pending. Share the secret link or joining code to rejoin.`,
                      'success',
                    );
                    setReinviteTarget(null);
                  } catch (err: any) {
                    showToast(err?.message || 'Failed to re-invite member', 'error');
                  } finally {
                    setIsReinviting(false);
                  }
                }}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Re-invite Member
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Correct Member Linking (Transfer or Mutual Swap) Modal */}
      {isIdentityModalOpen && !isMutationsLocked && (
        <div
          className="fixed inset-0 z-70 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setIsIdentityModalOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Correct Member Linking</h3>
                <p className="text-[11px] text-slate-500">Preserves member IDs and all past financial history</p>
              </div>
              <button
                type="button"
                onClick={() => setIsIdentityModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setIdentityMode('transfer')}
                className={`py-1.5 rounded-lg cursor-pointer ${
                  identityMode === 'transfer'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                    : 'text-slate-500'
                }`}
              >
                Transfer to Gmail
              </button>
              <button
                type="button"
                onClick={() => setIdentityMode('swap')}
                className={`py-1.5 rounded-lg cursor-pointer ${
                  identityMode === 'swap'
                    ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                    : 'text-slate-500'
                }`}
              >
                Swap Two Members
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  {identityMode === 'swap' ? 'First Member Slot' : 'Member Slot to Reassign'}
                </label>
                <select
                  value={identitySourceId}
                  onChange={(e) => setIdentitySourceId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <option value="">Select member...</option>
                  {activeMembers
                    .filter(m => m.role !== 'admin' && (identityMode === 'transfer' ? m.status !== 'removed' && m.status !== 'left' : m.status === 'active' && Boolean(m.uid)))
                    .map(m => (
                      <option key={m.memberId} value={m.memberId}>
                        {m.displayName} {m.email ? `(${m.email})` : `(${m.status})`}
                      </option>
                    ))}
                </select>
              </div>

              {identityMode === 'transfer' ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Intended Verified Gmail
                  </label>
                  <input
                    type="email"
                    value={identityTargetEmail}
                    onChange={(e) => setIdentityTargetEmail(e.target.value)}
                    placeholder="intended.user@gmail.com"
                    className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Second Active Member Slot
                  </label>
                  <select
                    value={identityTargetId}
                    onChange={(e) => setIdentityTargetId(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    <option value="">Select second member...</option>
                    {activeMembers
                      .filter(m => m.role !== 'admin' && m.status === 'active' && Boolean(m.uid) && m.memberId !== identitySourceId)
                      .map(m => (
                        <option key={m.memberId} value={m.memberId}>
                          {m.displayName} {m.email ? `(${m.email})` : ''}
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsIdentityModalOpen(false)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-500"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmittingIdentity || !identitySourceId}
                onClick={async () => {
                  setIsSubmittingIdentity(true);
                  try {
                    await requestIdentityCorrection({
                      groupId: group.id,
                      mode: identityMode,
                      sourceMemberId: identitySourceId,
                      targetMemberId: identityMode === 'swap' ? identityTargetId : undefined,
                      targetEmail: identityMode === 'transfer' ? identityTargetEmail.trim().toLowerCase() : undefined,
                    });
                    showToast('Identity correction request created. Confirmations appear in the Members panel.', 'success');
                    setIsIdentityModalOpen(false);
                  } catch (err: any) {
                    showToast(err?.message || 'Failed to create identity correction request', 'error');
                  } finally {
                    setIsSubmittingIdentity(false);
                  }
                }}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                {isSubmittingIdentity ? 'Sending...' : 'Request Correction'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Group Report & Export Modal */}
      <GroupReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        group={group}
        expenses={thisGroupExpenses}
        balances={balances}
        settlementHistory={activeSettlements}
        activeMembers={activeMembers}
        debts={[]}
        categories={SPLIT_EXPENSE_CATEGORIES}
        userProfileName={userProfileName}
        showToast={showToast}
      />

      {/* Share Constant Secret Link & Joining Code Modal */}
      {isShareInviteOpen && (
        <div
          className="fixed inset-0 z-70 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setIsShareInviteOpen(false)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                    Secret Link &amp; Joining Code
                  </h3>
                  <p className="text-[11px] text-slate-500 truncate">{group.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsShareInviteOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {inviteLoading ? (
              <div className="py-8 flex flex-col items-center justify-center text-center gap-2">
                <Loader2 className="w-7 h-7 text-emerald-500 animate-spin" />
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Verifying group invitation...</p>
              </div>
            ) : inviteError ? (
              <div className="space-y-3">
                <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300">
                  {inviteError}
                </div>
                <button
                  type="button"
                  onClick={loadConstantInviteCredentials}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : constantCreds ? (
              <div className="space-y-4">
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Anyone with Google Sign-In can join <strong>{constantCreds.groupName}</strong> using either the link or code below. Both stay constant for this group on Android and Web.
                </p>

                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      Constant Joining Code
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyInviteField(constantCreds.formattedCode, 'code')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 cursor-pointer"
                    >
                      {copiedInviteField === 'code' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedInviteField === 'code' ? 'Copied' : 'Copy Code'}</span>
                    </button>
                  </div>
                  <p className="text-xl font-black font-mono tracking-widest text-slate-900 dark:text-white select-all">
                    {constantCreds.formattedCode}
                  </p>
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      Constant Secret Link
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyInviteField(constantCreds.inviteUrl, 'link')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 cursor-pointer"
                    >
                      {copiedInviteField === 'link' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedInviteField === 'link' ? 'Copied' : 'Copy Link'}</span>
                    </button>
                  </div>
                  <p className="text-xs font-mono text-slate-700 dark:text-slate-300 break-all select-all">
                    {constantCreds.inviteUrl}
                  </p>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleShareConstantCredentials}
                    className="flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-md shadow-emerald-600/20 cursor-pointer"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>Share Link &amp; Code</span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      <GroupShareModal
        isOpen={shareModalState.isOpen}
        onClose={() => setShareModalState({ isOpen: false })}
        group={group}
        expense={shareModalState.expense}
        settlement={shareModalState.settlement}
        activeMembers={activeMembers}
        userProfileName={userProfileName}
      />
    </div>
  );
};
