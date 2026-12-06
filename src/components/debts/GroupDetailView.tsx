import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { useApp } from '../../context/AppContext';
import type { ExpenseGroup, GroupExpense, Debt, Account } from '../../types';
import { formatPaiseINR, paiseToRupees, rupeesToPaise, type GroupMember } from '../../types/groupExpense';
import { createGroupMemberIdResolver } from '../../utils/groupBalanceEngine';
import { formatINR, formatDate, SYSTEM_DEBT_ACCOUNT_ID, toInputDate } from '../../utils/formatters';
import {
  calculateGroupBalances,
  generateExpenseWhatsAppShare,
  generateSettlementWhatsAppShare,
  getMemberDisplayName,
  getMemberPhone,
  getLocalGroupMemberDisplayName,
  SimplifiedDebtTransfer,
} from '../../utils/groupExpenseEngine';
import { AddGroupExpenseModal } from './AddGroupExpenseModal';
import { CanonicalGroupSettlementModal } from './CanonicalGroupSettlementModal';
import { SettlementBankLinkModal } from './SettlementBankLinkModal';
import { GroupReportModal } from './GroupReportModal';
import { GroupShareModal } from './GroupShareModal';
import { DeleteGroupModal } from './DeleteGroupModal';
import { EditGroupModal } from './EditGroupModal';
import { generateGroupReportWhatsAppText } from '../../utils/groupReportEngine';
import type { ConstantGroupJoinCredentials } from '../../services/firebase/invitationService';
import { getCurrentGroupUser, signInWithGoogle } from '../../services/firebase/authService';
import { CLOUD_GROUP_DELETION_ENABLED } from '../../services/firebase/cloudGroupDeletion';
import { useGroupExpenseContext } from '../../context/GroupExpenseContext';
import { getGlobalGroupRepository } from '../../groupExpenseRepository/indexedDbRepository';
import type { Expense, Group as RepoGroup, Member as RepoMember, RepositoryConflict, Settlement } from '../../groupExpenseRepository/domain';
import { resolveGroupDebtContact } from '../../utils/groupDebtContact';
import { getGroupViewerMember } from '../../hooks/groupExpenseUiRepository';
import { groupPostingKey } from '../../utils/groupAccountingProjection';
import { filterGroupHistory, timelineToDateRange, type GroupHistoryType, type TimelineFilter } from '../../utils/transactionList';
import { normalizeIndianMobile, openWhatsAppShare } from '../../utils/phoneUtils';
import { formatInvitationShareMessage } from '../../services/invitationLinks';
import { findContactMatches, importedDeviceContactIds, isContactPickerSupported, pickPhoneContacts } from '../../utils/contactManager';
import { discoverRegisteredMemberExact } from '../../services/firebase/memberDiscovery';
import { isGroupExpenseNotificationsMuted, setGroupExpenseNotificationsMuted } from '../../services/groupExpenseNotifications';
import { SyncGlobeBadge } from '../common/SyncGlobeBadge';
import { TransactionHistoryControls } from '../common/TransactionHistoryControls';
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
  ArrowRight,
  TrendingUp,
  TrendingDown,
  Scale,
  Calendar,
  ExternalLink,
  X,
  CreditCard,
  MessageCircle,
  UserPlus,
  FileSpreadsheet,
  Printer,
  Archive,
  Copy,
  Check,
  KeyRound,
  Link2,
  Loader2,
  AlertTriangle,
  Info,
  Mail,
  RefreshCw,
  ArrowLeftRight,
  LogOut,
  UserCog,
  WifiOff,
  ArrowUp,
  Bell,
  BellOff,
} from 'lucide-react';
import { useRegisterOverlay } from '../../navigation/NavigationContext';

interface GroupDetailViewProps {
  groupId: string;
  onBack: () => void;
}

export const GroupDetailView: React.FC<GroupDetailViewProps> = ({ groupId, onBack }) => {
  const keyboardFormId = React.useId();
  const {
    debts,
    transactions,
    groupSettlementLinks,
    categories,
    userProfile,
    showToast,
    addDebtContact,
  } = useApp();

  const {
    activeGroup,
    myGroups,
    activeMembers,
    activeExpenses,
    expenseIngestion,
    isLoadingGroupDetail,
    activeSettlements,
    groupUser,
    setActiveGroupId,
    syncStatus,
    retrySyncFailures,
    dismissGroupSyncErrors,
    updateGroup,
    archiveGroup,
    unarchiveGroup,
    addMemberToGroup,
    updateMemberEmail,
    reinviteMember,
    leaveGroup,
    removeMemberFromGroup,
    identityCorrectionRequests,
    requestIdentityCorrection,
    confirmIdentityCorrection,
    cancelIdentityCorrection,
    deleteExpense,
    deleteSettlement,
    getConstantJoinCredentials,
  } = useGroupExpenseContext();

  useEffect(() => {
    setActiveGroupId(groupId);
    return () => setActiveGroupId(null);
  }, [groupId, setActiveGroupId]);

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const [financialConflicts, setFinancialConflicts] = useState<RepositoryConflict[]>([]);
  useEffect(() => {
    const repo = getGlobalGroupRepository();
    let stopped = false;
    let generation = 0;
    const refresh = async () => {
      const version = ++generation;
      const found: RepositoryConflict[] = [];
      let cursor: string | undefined;
      do {
        const page = await repo.listConflicts(groupId, { limit: 200, cursor });
        found.push(...page.items.filter(item => !item.resolvedAt));
        cursor = page.nextCursor;
      } while (cursor && !stopped);
      if (!stopped && version === generation) setFinancialConflicts(found);
    };
    const reload = () => void refresh().catch(error => console.warn('[Group conflicts]', error));
    reload();
    const unsubscribe = repo.subscribe(groupId, reload);
    return () => { stopped = true; unsubscribe(); };
  }, [groupId, groupUser?.uid]);

  const reviewConflict = async (id: string, reapply: boolean) => {
    try {
      const uid = groupUser?.uid ?? 'user_me';
      await getGlobalGroupRepository().reviewAdoptedConflict(id, reapply, {
        localIdentityId: uid, deviceId: 'device_default',
        authenticatedUploaderUid: uid === 'user_me' ? undefined : uid,
      });
      showToast(reapply ? 'Draft reapplied to the shared version' : 'Shared version kept', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to review this change', 'error');
    }
  };

  const resolveEntityConflict = async (conflict: RepositoryConflict, choice: 'keep_local' | 'accept_remote') => {
    try {
      const repo = getGlobalGroupRepository();
      const uid = groupUser?.uid ?? 'user_me';
      let expectedRevision: number | undefined;
      if (conflict.entityKind === 'expense') {
        expectedRevision = (await repo.getExpenseDetails(conflict.entityId))?.expense.revision;
      } else if (conflict.entityKind === 'settlement') {
        expectedRevision = (await repo.getSettlement(conflict.entityId))?.revision;
      } else if (conflict.entityKind === 'member') {
        let cursor: string | undefined;
        do {
          const page = await repo.listMembers(groupId, { limit: 200, cursor });
          const match = page.items.find(m => m.id === conflict.entityId);
          if (match) { expectedRevision = match.revision; break; }
          cursor = page.nextCursor;
        } while (cursor);
      } else if (conflict.entityKind === 'group') {
        expectedRevision = (await repo.getGroup(groupId))?.revision;
      }
      if (expectedRevision === undefined) {
        expectedRevision = conflict.revisions?.local ?? 1;
      }
      await repo.resolveConflict(conflict.id, {
        choice,
        expectedRevision,
        actor: {
          localIdentityId: uid,
          deviceId: 'device_default',
          authenticatedUploaderUid: uid === 'user_me' ? undefined : uid,
        },
      });
      showToast(choice === 'keep_local' ? 'Kept local changes' : 'Accepted remote version', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to resolve this conflict', 'error');
    }
  };

  const resolveMember = useMemo(() => createGroupMemberIdResolver(activeMembers), [activeMembers]);
  const rawGroup = activeGroup?.id === groupId ? activeGroup : myGroups.find(g => g.id === groupId);
  const settlementViewer = rawGroup && getGroupViewerMember(rawGroup, activeMembers, groupUser?.uid ?? 'user_me');
  const currentMemberId = settlementViewer?.memberId ?? resolveMember(groupUser?.uid ?? 'user_me');
  const localMemberDisplay = (id: string) => {
    const member = activeMembers.find(row => row.memberId === id || row.uid === id || row.memberId === `m_${id}` ||
      row.uid && id === `m_${row.uid}` || row.memberId === id.replace(/^m_/, ''));
    return member
      ? getLocalGroupMemberDisplayName(groupId, member, debts)
      : getMemberDisplayName(id, debts, userProfile?.name || 'You', activeMembers);
  };
  const hasLegacySelf = activeMembers.some(member => member.memberId === 'user_me');
  const resolveLegacyMember = useMemo(() => (id: string) => id === 'user_me' && !hasLegacySelf
    ? currentMemberId
    : resolveMember(id), [currentMemberId, hasLegacySelf, resolveMember]);
  const viewerBindings = activeMembers.filter(member =>
    member.uid === (groupUser?.uid ?? 'user_me') && member.status === 'active');
  const canDeleteExpense = viewerBindings.length === 1;
  const canRecordSettlement = Boolean(settlementViewer);
  const currentMemberRecord = activeMembers.find(member => member.memberId === currentMemberId);
  const isOwner = Boolean(
    (groupUser?.uid && groupUser.uid !== 'user_me' && rawGroup?.createdBy === groupUser.uid) ||
    currentMemberRecord?.role === 'admin',
  );
  const isSharedGroup = Boolean(
    rawGroup && (
      rawGroup.publicationState
        ? rawGroup.publicationState !== 'local_only'
        : (rawGroup.memberUIDs?.length ?? 0) > 0 || Boolean(rawGroup.inviteToken || rawGroup.accessCode)
    ),
  );
  const isSharedRemovalOrLeaveBlocked = isSharedGroup && !CLOUD_GROUP_DELETION_ENABLED;
  const group = useMemo<ExpenseGroup | null>(() => {
    if (!rawGroup) return null;
    const ids = activeMembers.length > 0 ? activeMembers.map(member => member.memberId) : rawGroup.memberIds ?? [];
    const uids = 'memberUIDs' in rawGroup ? rawGroup.memberUIDs : [];
    return {
      ...rawGroup,
      createdAt: typeof rawGroup.createdAt === 'number' ? new Date(rawGroup.createdAt).toISOString() : rawGroup.createdAt,
      syncStatus: rawGroup.syncStatus === 'synced' || rawGroup.syncStatus === 'pending' ? rawGroup.syncStatus : undefined,
      memberIds: [...new Set([...ids, ...uids].filter(Boolean).map(resolveLegacyMember))],
    };
  }, [activeMembers, rawGroup, resolveLegacyMember]);

  const [groupNotificationsMuted, setGroupNotificationsMuted] = useState(false);
  useEffect(() => {
    setGroupNotificationsMuted(isGroupExpenseNotificationsMuted(groupUser?.uid, groupId));
  }, [groupId, groupUser?.uid]);
  const toggleGroupNotifications = () => {
    if (!groupUser?.uid) return;
    const muted = !groupNotificationsMuted;
    setGroupExpenseNotificationsMuted(groupUser.uid, groupId, muted);
    setGroupNotificationsMuted(muted);
    showToast(muted ? 'Group expense notifications muted' : 'Group expense notifications enabled', 'info');
  };

  // Tabs: 'transactions' | 'balances'
  const [activeTab, setActiveTab] = useState<'transactions' | 'balances'>('transactions');
  const [confirmDeleteExpense, setConfirmDeleteExpense] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);

  // Modals
  const [isAddExpenseOpen, setIsAddExpenseOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<GroupExpense | null>(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [isEditGroupOpen, setIsEditGroupOpen] = useState(false);
  const [shareModalState, setShareModalState] = useState<{
    isOpen: boolean;
    expense?: GroupExpense | null;
    settlement?: SimplifiedDebtTransfer | null;
  }>({ isOpen: false });

  // Canonical Settle-up & Passbook Link modal state
  const [canonicalSettleTarget, setCanonicalSettleTarget] = useState<{
    fromId: string;
    toId: string;
    initialAmountRupees: string;
  } | null>(null);
  const [linkSettlementTarget, setLinkSettlementTarget] = useState<import('../../types/groupExpense').SettlementRecord | null>(null);

  // Selected Expense Detail Action Sheet
  const [selectedExpenseForView, setSelectedExpenseForView] = useState<GroupExpense | null>(null);
  const selectedExpenseHasDepartedMember = useMemo(() => {
    if (!selectedExpenseForView) return false;
    const departedIds = new Set(
      activeMembers
        .filter((m) => m.status === 'removed' || m.status === 'left')
        .flatMap((m) => [m.memberId, ...(m.uid ? [m.uid] : [])]),
    );
    if (departedIds.size === 0) return false;
    const hasDeparted = (id: string | undefined) =>
      Boolean(id && (departedIds.has(id) || departedIds.has(resolveMember(id))));
    const payerInvolved =
      selectedExpenseForView.payers && selectedExpenseForView.payers.length > 0
        ? selectedExpenseForView.payers.some((p) => p.amountPaise > 0 && hasDeparted(p.uid))
        : rupeesToPaise(selectedExpenseForView.totalAmount) > 0 && hasDeparted(selectedExpenseForView.paidBy);
    const splitInvolved = selectedExpenseForView.splits.some(
      (s) => rupeesToPaise(s.amount) > 0 && hasDeparted(s.memberId),
    );
    return payerInvolved || splitInvolved;
  }, [selectedExpenseForView, activeMembers, resolveMember]);

  // Add Member to Group state
  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  const [membersExpanded, setMembersExpanded] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [newMemberPhone, setNewMemberPhone] = useState('');
  const [newMemberPhoneContactId, setNewMemberPhoneContactId] = useState('');
  const [newMemberUpi, setNewMemberUpi] = useState('');
  const [isAddingMember, setIsAddingMember] = useState(false);
  const addingMember = useRef(false);

  // Member Gmail assignment / Re-invite / Identity correction / Leave modals
  const [emailEditTarget, setEmailEditTarget] = useState<{ memberId: string; displayName: string; email: string } | null>(null);
  const [reinviteTarget, setReinviteTarget] = useState<{ memberId: string; displayName: string; email: string } | null>(null);
  const [isIdentityModalOpen, setIsIdentityModalOpen] = useState(false);
  const [identityMode, setIdentityMode] = useState<'transfer' | 'swap'>('transfer');
  const [identitySourceId, setIdentitySourceId] = useState('');
  const [identityTargetId, setIdentityTargetId] = useState('');
  const [identityTargetEmail, setIdentityTargetEmail] = useState('');
  const [isSubmittingIdentity, setIsSubmittingIdentity] = useState(false);
  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState(false);
  const [isLeavingGroup, setIsLeavingGroup] = useState(false);

  // Recorded settlement deletion state
  const [confirmDeleteSettlementId, setConfirmDeleteSettlementId] = useState<string | null>(null);
  const [isDeletingSettlement, setIsDeletingSettlement] = useState(false);

  // Share Constant Secret Link & Joining Code modal state
  const [isShareInviteOpen, setIsShareInviteOpen] = useState(false);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [constantCreds, setConstantCreds] = useState<ConstantGroupJoinCredentials | null>(null);
  const [copiedInviteField, setCopiedInviteField] = useState<'link' | 'code' | null>(null);

  // Register Tier 1 Modals & Overlays
  useRegisterOverlay(isAddExpenseOpen, 'group_add_expense_modal', 'Add Group Expense', () => setIsAddExpenseOpen(false));
  useRegisterOverlay(isReportModalOpen, 'group_detail_report_modal', 'Group Report', () => setIsReportModalOpen(false));
  useRegisterOverlay(!!selectedExpenseForView, 'group_expense_view', 'Expense Details', () => {
    setSelectedExpenseForView(null);
    setConfirmDeleteExpense(false);
  });
  useRegisterOverlay(Boolean(selectedExpenseForView && confirmDeleteExpense), 'group_confirm_delete_expense', 'Confirm Delete Expense', () => setConfirmDeleteExpense(false));
  useRegisterOverlay(isAddMemberOpen, 'group_add_member_modal', 'Add Group Member', () => setIsAddMemberOpen(false));
  useRegisterOverlay(Boolean(emailEditTarget), 'group_edit_member_email_modal', 'Assign Member Gmail', () => setEmailEditTarget(null));
  useRegisterOverlay(Boolean(reinviteTarget), 'group_reinvite_member_modal', 'Re-invite Member', () => setReinviteTarget(null));
  useRegisterOverlay(isIdentityModalOpen, 'group_identity_correction_modal', 'Correct Member Linking', () => setIsIdentityModalOpen(false));
  useRegisterOverlay(isLeaveModalOpen, 'group_leave_modal', 'Leave Group', () => setIsLeaveModalOpen(false));
  useRegisterOverlay(isShareInviteOpen, 'group_share_invite_modal', 'Share Group Invite', () => setIsShareInviteOpen(false));
  useRegisterOverlay(Boolean(confirmDeleteSettlementId), 'group_confirm_delete_settlement', 'Confirm Delete Settlement', () => setConfirmDeleteSettlementId(null));

  const nonMemberContacts = useMemo(() => {
    if (!group) return [];
    const memberContacts = new Set(activeMembers.map(member => resolveGroupDebtContact(group.id, member, debts).contact?.id));
    const memberUids = new Set(activeMembers.map(member => member.uid).filter(Boolean));
    return debts.filter(contact => !contact.id.startsWith('debt_group_') && !memberContacts.has(contact.id) &&
      (!contact.linkedUid || !memberUids.has(contact.linkedUid)));
  }, [debts, group, activeMembers]);

  const memberNameQuery = newMemberName.trim().toLowerCase();
  const matchingContacts = memberNameQuery
    ? nonMemberContacts.filter(contact => contact.personName.toLowerCase().includes(memberNameQuery) ||
      Boolean(normalizeIndianMobile(newMemberPhone)) && normalizeIndianMobile(contact.phone) === normalizeIndianMobile(newMemberPhone))
    : nonMemberContacts;
  const addMemberMatches = findContactMatches({ personName: newMemberName, phone: newMemberPhone,
    email: newMemberEmail, phoneContactId: newMemberPhoneContactId }, nonMemberContacts);
  const [createDifferentMember, setCreateDifferentMember] = useState(false);

  const saveMember = async (member: Pick<GroupMember, 'displayName' | 'email' | 'phone' | 'upiId'>, contactId?: string) => {
    if (!group || addingMember.current) return;
    if (contactId && !nonMemberContacts.some(contact => contact.id === contactId)) {
      showToast('This contact already belongs to the group.', 'info');
      return;
    }
    addingMember.current = true;
    setIsAddingMember(true);
    try {
      const linkedContactId = contactId ?? (newMemberPhoneContactId ? addDebtContact({
        personName: member.displayName,
        email: member.email ?? undefined,
        phone: member.phone ?? undefined,
        contactSource: 'phone_import',
        phoneContactId: newMemberPhoneContactId,
      }) : undefined);
      if (linkedContactId && activeMembers.some(existing =>
        resolveGroupDebtContact(group.id, existing, debts).contact?.id === linkedContactId)) {
        throw new Error('This contact is already a member of this group.');
      }
      await addMemberToGroup(group.id, {
        ...member,
        memberId: 'm_' + crypto.randomUUID(),
        uid: null,
        role: 'member',
        status: 'pending',
        joinedAt: Date.now(),
        invitedBy: userProfile?.name?.trim() || groupUser?.displayName?.trim() || 'Group Organizer',
      }, linkedContactId);
      showToast(`Added ${member.displayName} to ${group.name}`, 'success');
      setNewMemberName('');
      setNewMemberEmail('');
      setNewMemberPhone('');
      setNewMemberPhoneContactId('');
      setCreateDifferentMember(false);
      setNewMemberUpi('');
      setIsAddMemberOpen(false);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to add member.', 'error');
    } finally {
      addingMember.current = false;
      setIsAddingMember(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberName.trim()) return;
    if (addMemberMatches.length > 0 && !createDifferentMember) {
      showToast('Use an existing contact or confirm this is a different person.', 'info');
      return;
    }
    const email = newMemberEmail.trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showToast('Enter a valid email address or leave Email blank.', 'error');
      return;
    }
    await saveMember({
      displayName: newMemberName.trim(),
      email: email || undefined,
      phone: normalizeIndianMobile(newMemberPhone) || undefined,
      upiId: newMemberUpi.trim() || undefined,
    });
  };

  const handleAddExistingContact = (contactId: string) => {
    const contact = nonMemberContacts.find(item => item.id === contactId);
    if (contact) void saveMember({
      displayName: contact.personName,
      email: contact.email,
      phone: contact.phone,
    }, contact.id);
  };

  const openWhatsApp = (message: string, phone?: string | null) => {
    void openWhatsAppShare(message, phone);
  };

  const memberShareInProgress = useRef(false);

  const verifyShareCredentials = async (groupId: string, groupName: string) => {
    if (!getCurrentGroupUser()?.providerData.some(provider => provider.providerId === 'google.com')) {
      await signInWithGoogle();
    }
    return getConstantJoinCredentials(groupId, groupName);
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
    const text = formatInvitationShareMessage(constantCreds.groupName, constantCreds.inviteUrl, constantCreds.accessCode);
    try {
      if (Capacitor.isNativePlatform()) {
        await Share.share({ title: 'Share group invitation', text });
      } else if (navigator.share) {
        await navigator.share({ title: 'Share group invitation', text });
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

  const handleShareMemberInvitation = async (memberPhone?: string | null) => {
    if (!group || memberShareInProgress.current) return;
    memberShareInProgress.current = true;
    try {
      showToast('Verifying group invitation…', 'info');
      const credentials = await verifyShareCredentials(group.id, group.name);
      openWhatsApp(formatInvitationShareMessage(credentials.groupName, credentials.inviteUrl, credentials.accessCode), memberPhone);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to share the group invitation.', 'error');
    } finally {
      memberShareInProgress.current = false;
    }
  };

  const [memberToRemove, setMemberToRemove] = useState<string | null>(null);
  useRegisterOverlay(Boolean(memberToRemove), 'group_confirm_remove_member', 'Confirm Remove Member', () => setMemberToRemove(null));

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

  const historyScrollRef = useRef<HTMLDivElement>(null);
  const [showHistoryScrollTop, setShowHistoryScrollTop] = useState(false);
  useEffect(() => {
    const node = historyScrollRef.current;
    if (!node) return;
    const onScroll = () => setShowHistoryScrollTop(node.scrollTop > 360);
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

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

  const [visibleExpenseCount, setVisibleExpenseCount] = useState(50);
  const [expenseSearch, setExpenseSearch] = useState('');
  const [expenseSort, setExpenseSort] = useState<'newest' | 'oldest' | 'highest' | 'lowest'>(() => (localStorage.getItem(`finsync:group-expense-sort:${groupUser?.uid ?? userProfile?.uid ?? 'local'}:${groupId}`) as any) || 'newest');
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
    try { setExpenseSort((localStorage.getItem(`finsync:group-expense-sort:${groupUser?.uid ?? userProfile?.uid ?? 'local'}:${groupId}`) as any) || 'newest'); } catch { setExpenseSort('newest'); }
  }, [groupId, groupUser?.uid, userProfile?.uid]);

  const sharedExpenses = useMemo(() => activeExpenses.filter(expense => expense.groupId === groupId), [activeExpenses, groupId]);
  const historyNeedsRecovery = expenseIngestion.recovery > 0;

  const historySyncUnresolved = expenseIngestion.temporary > 0 || expenseIngestion.listenerUnavailable;
  const hasUnverifiedHistory = historyNeedsRecovery || historySyncUnresolved;

  const thisGroupExpenses = useMemo<GroupExpense[]>(() => {
    const expenses = sharedExpenses.filter(expense => !expense.isDeleted).map((expense): GroupExpense => {
      const linkedPaymentTx = transactions.find(
        tx =>
          tx.groupExpenseId === expense.id &&
          !tx.unlinkedFromGroupId &&
          tx.fromAccountId !== SYSTEM_DEBT_ACCOUNT_ID,
      );
      const linkedShareTx = transactions.find(
        tx =>
          tx.groupExpenseId === expense.id &&
          !tx.unlinkedFromGroupId &&
          tx.tags?.includes('PersonalShare'),
      );
      return {
        id: expense.id,
        groupId: expense.groupId,
        title: expense.title,
        totalAmount: paiseToRupees(expense.amountPaise),
        paidBy: expense.payers[0]?.uid || 'user_me',
        paidByName: expense.payers[0]?.displayName || 'Member',
        payers: expense.payers,
        date: expense.date,
        time: expense.time,
        splitType: expense.splitMode === 'equal'
          ? 'EQUAL'
          : expense.splitMode === 'exact'
          ? 'EXACT'
          : expense.splitMode === 'percentage'
          ? 'PERCENT'
          : expense.splitMode === 'adjustment'
          ? 'ADJUSTMENT'
          : 'SHARES',
        splits: expense.splits.map(split => ({
          memberId: split.uid,
          amount: paiseToRupees(split.amountPaise),
          percentage: split.percentage,
          shares: split.shares,
          adjustment: split.adjustmentPaise !== undefined ? paiseToRupees(split.adjustmentPaise) : undefined,
        })),
        note: expense.description,
        categoryId: expense.categoryId,
        accountId: expense.accountId ?? linkedPaymentTx?.fromAccountId,
        includeMyShareInPersonal:
          expense.includeMyShareInPersonal ?? (linkedShareTx ? true : undefined),
        createdAt: new Date(expense.createdAt || Date.now()).toISOString(),
        syncStatus: expense.syncStatus && expense.syncStatus !== 'synced' ? 'pending' : 'synced',
      };
    });
    return [...expenses].sort((a, b) => b.date.localeCompare(a.date));
  }, [sharedExpenses, transactions]);

  const displayedGroupExpenses = useMemo(() => {
    return thisGroupExpenses.slice(0, visibleExpenseCount);
  }, [thisGroupExpenses, visibleExpenseCount]);
  const expenseDateRange = timelineToDateRange(expenseTimeline, expenseFrom, expenseTo);
  const filteredGroupExpenses = useMemo(() => {
    const items = thisGroupExpenses.map(exp => ({
      ...exp,
      amount: exp.totalAmount,
      type: 'expense' as const,
      searchText: `${exp.title} ${exp.note || ''} ${(exp.payers || []).map(p => p.displayName || p.uid).join(' ')} ${exp.paidByName || ''} ${exp.splits.map(s => localMemberDisplay(s.memberId)).join(' ')}`,
      memberIds: [...new Set([exp.paidBy, ...(exp.payers || []).map(p => p.uid), ...exp.splits.map(s => s.memberId)].flatMap(id => [id, activeMembers.find(member => member.uid === id)?.memberId].filter(Boolean) as string[]))],
    }));
    return filterGroupHistory(items, { query: expenseSearch, ...expenseDateRange, memberId: expenseMember, type: expenseType, sort: expenseSort });
  }, [thisGroupExpenses, expenseSearch, expenseDateRange.from, expenseDateRange.to, expenseMember, expenseType, expenseSort, localMemberDisplay]);
  const filteredSettlements = useMemo(() => {
    const items = activeSettlements.map(settlement => ({
      ...settlement,
      amount: paiseToRupees(settlement.amountPaise),
      type: 'settlement' as const,
      searchText: `${settlement.payerName || localMemberDisplay(settlement.payerUID)} ${settlement.receiverName || localMemberDisplay(settlement.receiverUID)} ${settlement.note || ''}`,
      memberIds: [settlement.payerUID, settlement.receiverUID, activeMembers.find(member => member.uid === settlement.payerUID)?.memberId, activeMembers.find(member => member.uid === settlement.receiverUID)?.memberId].filter(Boolean) as string[],
      date: settlement.date || toInputDate(new Date(settlement.createdAt || Date.now())),
    }));
    return filterGroupHistory(items, { query: expenseSearch, ...expenseDateRange, memberId: expenseMember, type: expenseType, sort: expenseSort });
  }, [activeSettlements, expenseSearch, expenseDateRange.from, expenseDateRange.to, expenseMember, expenseType, expenseSort, localMemberDisplay]);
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
  useEffect(() => { try { localStorage.setItem(`finsync:group-expense-sort:${groupUser?.uid ?? userProfile?.uid ?? 'local'}:${groupId}`, expenseSort); } catch { /* best effort */ } }, [groupId, groupUser?.uid, userProfile?.uid, expenseSort]);

  const balances = useMemo(() => calculateGroupBalances(
    group ?? { id: groupId, memberIds: [] },
    sharedExpenses,
    debts,
    userProfile?.name || 'You',
    activeMembers,
    activeSettlements,
    currentMemberId,
  ), [group, groupId, sharedExpenses, debts, userProfile?.name, activeMembers, activeSettlements, currentMemberId]);
  const { totalSpent, userNetBalance, memberBalances, suggestedSettlements, isReconciled } = balances;
  const displayTransfers = suggestedSettlements;
  const isGroupDeleted = Boolean(rawGroup?.isDeleted);
  const isGroupTerminal = Boolean(
    rawGroup?.isTerminal ||
    (rawGroup?.deletionStatus && rawGroup.deletionStatus !== 'active'),
  );
  const isCurrentUserActive = !currentMemberRecord || currentMemberRecord.status === 'active';
  const isMutationsLocked = isGroupDeleted || isGroupTerminal || !isCurrentUserActive;
  const groupSyncStats = syncStatus.byGroup[groupId];
  const hasCurrentUserClosed = Boolean(
    groupUser?.uid &&
      groupUser.uid !== 'user_me' &&
      rawGroup?.cloudDeletedMemberUIDs?.includes(groupUser.uid)
  );
  const isRemovedOnAnotherDevice = Boolean(!isGroupDeleted && hasCurrentUserClosed);
  const canEditGroup = !isMutationsLocked && !hasCurrentUserClosed && (
    isSharedGroup
      ? Boolean(groupUser?.uid && groupUser.uid !== 'user_me' && viewerBindings.length === 1 &&
        !rawGroup?.departedMemberUIDs?.includes(groupUser.uid))
      : viewerBindings.length === 1 || (
        rawGroup?.createdBy === 'user_me' &&
        activeMembers.some(member => member.uid === 'user_me' && member.role === 'admin' && member.status === 'active')
      )
  );
  const activeAuthParticipantUIDs = useMemo(() => {
    const uids = activeMembers
      .filter((m) => m.status === 'active' && m.uid && m.uid !== 'user_me')
      .map((m) => m.uid as string);
    return Array.from(new Set(uids));
  }, [activeMembers]);

  // Open Canonical Settle Up Modal
  const handleOpenSettleModal = (transfer: SimplifiedDebtTransfer) => {
    setCanonicalSettleTarget({
      fromId: transfer.fromId,
      toId: transfer.toId,
      initialAmountRupees: transfer.amount.toString(),
    });
  };

  // Share expense via GroupShareModal
  const handleShareExpenseWhatsApp = (exp: GroupExpense, e: React.MouseEvent) => {
    e.stopPropagation();
    setShareModalState({
      isOpen: true,
      expense: exp,
      settlement: null,
    });
  };

  // WhatsApp reminder for settle up via GroupShareModal
  const handleShareSettlementWhatsApp = (transfer: SimplifiedDebtTransfer, e: React.MouseEvent) => {
    e.stopPropagation();
    setShareModalState({
      isOpen: true,
      expense: null,
      settlement: transfer,
    });
  };

  // Summary share for entire group via WhatsApp direct intent
  const handleShareGroupSummaryWhatsApp = () => {
    if (!group) return;
    try {
      const msg = generateGroupReportWhatsAppText({
        group,
        expenses: thisGroupExpenses,
        balances,
        debts,
        categories,
        userProfileName: userProfile?.name || 'You',
        activeMembers,
      });
      void openWhatsAppShare(msg);
      showToast('Opening WhatsApp with group summary...', 'success');
    } catch (e) {
      showToast('Failed to open WhatsApp share', 'error');
    }
  };

  if (!group) {
    return (
      <div className="flex flex-col items-center justify-center h-full p-8 text-center bg-white dark:bg-slate-900">
        <p className="text-sm font-bold text-slate-500 dark:text-slate-400 mb-4">
          {isLoadingGroupDetail ? 'Loading group…' : 'Group not found or has been deleted.'}
        </p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold cursor-pointer transition-colors"
        >
          Go Back
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 overflow-hidden">
      {/* Top Header */}
      <div className="flex flex-col px-4 sm:px-6 pb-3.5 pt-[calc(0.875rem+var(--safe-area-top,env(safe-area-inset-top,0px)))] border-b border-slate-100 dark:border-slate-800 shrink-0 gap-3">
        {/* Line 1: Back + Group Name & Metadata */}
        <div className="flex items-center justify-between gap-3 min-w-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={onBack}
              className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            {group.logoDataUrl && (
              <img src={group.logoDataUrl} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover" />
            )}
            <div className="min-w-0 flex-1">
              <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white truncate">
                {group.name}
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="flex items-center gap-1 font-semibold">
                  <Users className="w-3.5 h-3.5" />
                  {group.memberIds.length} members
                </span>
                {isGroupTerminal ? (
                  <span className="px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold text-[10px] border border-amber-200/70 dark:border-amber-800/60">
                    Closed
                  </span>
                ) : !isCurrentUserActive ? (
                  <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-[10px] border border-slate-200 dark:border-slate-700">
                    Not Joined
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-bold text-[10px] border border-emerald-500/20">
                    Active
                  </span>
                )}
                {group.description && (
                  <>
                    <span>•</span>
                    <span className="truncate max-w-[180px] sm:max-w-xs">{group.description}</span>
                  </>
                )}
              </div>
            </div>
          </div>
          {!isGroupDeleted && (() => {
            const groupOutbox = syncStatus.byGroup[group.id];
            const detailedState = groupOutbox?.detailedState ?? (
              rawGroup?.publicationState === 'local_only'
                ? 'saved_locally'
                : group.syncStatus === 'synced'
                ? 'synchronized'
                : 'pending_sync'
            );
            const fallbackStatus =
              detailedState === 'rejected' || detailedState === 'temporarily_failed' || (groupOutbox?.failedCount ?? 0) > 0
                ? 'failed'
                : detailedState === 'synchronized'
                ? 'synced'
                : 'pending';
            return (
              <div className="shrink-0">
                <SyncGlobeBadge
                  status={fallbackStatus}
                  detailedState={detailedState}
                  onSync={() => retrySyncFailures(group.id)}
                  title={
                    (detailedState === 'rejected' || detailedState === 'temporarily_failed') && groupOutbox?.lastError
                      ? `Sync error: ${groupOutbox.lastError} (Tap to retry)`
                      : undefined
                  }
                />
              </div>
            );
          })()}
        </div>

        {/* Line 2 (Separate Line Below Group Name): Tools & Action Buttons */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800/80">
          {canEditGroup && (
            <button
              type="button"
              onClick={() => setIsEditGroupOpen(true)}
              className="flex items-center gap-1 rounded-xl bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            >
              <Edit2 className="w-3.5 h-3.5" />
              <span>Edit Group</span>
            </button>
          )}
          {!isGroupDeleted && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await (group.isArchived ? unarchiveGroup(group.id) : archiveGroup(group.id));
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Could not change the group archive status', 'error');
                }
              }}
              title={group.isArchived ? 'Show group in Active list again' : 'Hide group locally on this device (balances stay intact)'}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer ${
                group.isArchived
                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              <span>{group.isArchived ? 'Unhide' : 'Hide Locally'}</span>
            </button>
          )}

          {!isGroupDeleted && !isGroupTerminal && currentMemberRecord?.status === 'active' && groupUser?.uid && (
            <button
              type="button"
              onClick={toggleGroupNotifications}
              title={groupNotificationsMuted ? 'Unmute new group expense notifications' : 'Mute new group expense notifications'}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer border ${
                groupNotificationsMuted
                  ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60'
                  : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-700'
              }`}
            >
              {groupNotificationsMuted ? <BellOff className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
              <span>{groupNotificationsMuted ? 'Unmute' : 'Mute'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsReportModalOpen(true)}
            title="Generate PDF or Excel/CSV Split Report"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-2xs transition-all cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Report & Export</span>
          </button>

          {!isGroupDeleted && (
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

          {!isGroupDeleted && !isMutationsLocked && currentMemberRecord?.status === 'active' && activeAuthParticipantUIDs.length > 1 && (
            <button
              type="button"
              onClick={() => setIsLeaveModalOpen(true)}
              title="Permanently leave this group"
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-600 dark:text-rose-400 text-xs font-bold transition-colors cursor-pointer border border-rose-200/60 dark:border-rose-800/60"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Leave</span>
            </button>
          )}

          {!isGroupDeleted && (
            <button
              type="button"
              onClick={() => setIsDeleteModalOpen(true)}
              title="Delete group"
              className="p-2 rounded-xl text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main Body */}
      <div ref={historyScrollRef} className="relative flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 pb-[calc(9rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]">
        {!isOnline && (
          <div className="p-3 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-200">
            <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              <strong>Offline:</strong> Updates are saved locally on this device and queued to sync automatically when reconnected.
            </span>
          </div>
        )}

        {isRemovedOnAnotherDevice && (
          <div className="p-4 rounded-2xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <Info className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h4 className="text-xs sm:text-sm font-bold text-sky-950 dark:text-sky-100">
                  Closed on another device
                </h4>
                <p className="text-[11px] text-sky-800 dark:text-sky-300 mt-0.5 leading-relaxed">
                  You closed or deleted this group on another device using this Google account. Choose whether to keep or remove its personal ledger entries on this device.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsDeleteModalOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold shrink-0 cursor-pointer"
            >
              Choose Local Option
            </button>
          </div>
        )}

        {isGroupTerminal && !isGroupDeleted && !hasCurrentUserClosed && (
          <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <h4 className="text-xs sm:text-sm font-bold text-amber-900 dark:text-amber-200">
                Group Permanently Closed (Read-Only History)
              </h4>
              <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5 leading-relaxed">
                This group is permanently closed. Expenses, settlements, member edits, and invitations are locked, while your local financial history remains preserved.
              </p>
            </div>
          </div>
        )}

        {!isGroupDeleted && !isGroupTerminal && !hasCurrentUserClosed && (currentMemberRecord?.status === 'left' || currentMemberRecord?.status === 'removed') && (
          <div className="p-4 rounded-2xl bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <Info className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                  {currentMemberRecord.status === 'left'
                    ? 'You Left This Group (Read-Only Local History)'
                    : 'Removed from Group (Read-Only Local History)'}
                </h4>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                  Past expenses and settlements are preserved read-only on this device. Choose Keep Ledger (default) or Complete Deletion for this local copy, or wait to be re-invited.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsDeleteModalOpen(true)}
              className="px-3.5 py-2 rounded-xl bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 text-xs font-bold shrink-0 cursor-pointer hover:opacity-90"
            >
              Choose Local Option
            </button>
          </div>
        )}

        {Boolean(groupSyncStats?.pendingCount) && !groupSyncStats?.failedCount && (
          <div className="p-3 rounded-2xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900/60 flex items-start gap-2 text-xs text-sky-900 dark:text-sky-200">
            <Info className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
            <p className="leading-snug">
              <strong>{groupSyncStats?.pendingCount} pending change{groupSyncStats?.pendingCount === 1 ? '' : 's'} queued:</strong>{' '}
              Saved locally and ready to synchronize automatically when online and signed in.
            </p>
          </div>
        )}

        {Boolean(groupSyncStats?.failedCount) && (
          <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-rose-900 dark:text-rose-200">
                  Offline change could not sync ({groupSyncStats?.failedCount})
                </p>
                <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5 leading-snug">
                  {groupSyncStats?.lastError || 'Blocked by remote group state. Dismiss to clear this warning.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!isGroupTerminal && (
                <button
                  type="button"
                  onClick={() => void retrySyncFailures(group.id)}
                  className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold cursor-pointer"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => void dismissGroupSyncErrors(group.id)}
                className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {financialConflicts.map(conflict => {
          const describeBranch = (raw: unknown): string => {
            if (!raw || typeof raw !== 'object') return 'Unavailable';
            const box = raw as { entity?: Record<string, unknown>; expense?: Expense };
            const obj = box.entity ?? box.expense ?? (raw as Record<string, unknown>);
            if (conflict.entityKind === 'expense') {
              const exp = obj as Partial<Expense>;
              return `${exp.title ?? 'Expense'} • ${typeof exp.amountPaise === 'number' ? formatPaiseINR(exp.amountPaise) : ''}${exp.deletedAt !== undefined ? ' (deleted)' : ''}`;
            }
            if (conflict.entityKind === 'settlement') {
              const set = obj as Partial<Settlement>;
              return `${set.status ?? 'settlement'} • ${typeof set.amountPaise === 'number' ? formatPaiseINR(set.amountPaise) : ''}${set.deletedAt !== undefined ? ' (deleted)' : ''}`;
            }
            if (conflict.entityKind === 'member') {
              const mem = obj as Partial<RepoMember>;
              return `${mem.displayName ?? 'Member'} (${mem.role ?? 'member'}, ${mem.status ?? 'unknown'})${mem.email ? ` • ${mem.email}` : ''}`;
            }
            const grp = obj as Partial<RepoGroup>;
            return `${grp.name ?? 'Group'} (${grp.currency ?? 'INR'})${grp.deletedAt !== undefined ? ' (deleted)' : ''}`;
          };

          if (conflict.adoptedSharedHead) {
            const remoteObj = (conflict.remoteValue && typeof conflict.remoteValue === 'object')
              ? ((conflict.remoteValue as { entity?: Record<string, unknown> }).entity ?? (conflict.remoteValue as Record<string, unknown>))
              : undefined;
            const isRemoteDeleted = Boolean(remoteObj && 'deletedAt' in remoteObj && remoteObj.deletedAt !== undefined);
            return (
              <section key={conflict.id} className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-sm dark:border-amber-800 dark:bg-amber-950/30">
                <p className="font-semibold text-amber-950 dark:text-amber-100">
                  {isRemoteDeleted ? `Shared deletion applied (${conflict.entityKind})` : `Shared version applied (${conflict.entityKind})`}
                </p>
                <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
                  Your {conflict.entityKind} draft: {describeBranch(conflict.localValue)}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-3">
                  <button
                    type="button"
                    className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-xs font-bold cursor-pointer"
                    onClick={() => void reviewConflict(conflict.id, false)}
                  >
                    {isRemoteDeleted ? 'Acknowledge & keep deleted' : 'Keep shared version'}
                  </button>
                  {!isRemoteDeleted && (
                    <button
                      type="button"
                      className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer"
                      onClick={() => void reviewConflict(conflict.id, true)}
                    >
                      Reapply draft
                    </button>
                  )}
                </div>
              </section>
            );
          }

          return (
            <section key={conflict.id} className="rounded-xl border border-purple-200 bg-purple-50/70 p-3.5 text-sm dark:border-purple-800 dark:bg-purple-950/30 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="font-bold text-purple-950 dark:text-purple-100 capitalize">
                  Sync conflict on {conflict.entityKind}
                </p>
                <span className="text-[11px] font-semibold text-purple-700 dark:text-purple-300">
                  {conflict.reason.replace(/_/g, ' ')}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg bg-white/80 dark:bg-slate-900/80 p-2 border border-purple-200/70 dark:border-purple-800/70">
                  <p className="font-bold text-slate-600 dark:text-slate-300">Local branch</p>
                  <p className="mt-0.5 text-slate-800 dark:text-slate-100">{describeBranch(conflict.localValue)}</p>
                </div>
                <div className="rounded-lg bg-white/80 dark:bg-slate-900/80 p-2 border border-purple-200/70 dark:border-purple-800/70">
                  <p className="font-bold text-slate-600 dark:text-slate-300">Remote branch</p>
                  <p className="mt-0.5 text-slate-800 dark:text-slate-100">{describeBranch(conflict.remoteValue)}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2.5 pt-0.5">
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-purple-300 dark:border-purple-700 text-xs font-bold text-purple-800 dark:text-purple-200 cursor-pointer"
                  onClick={() => void resolveEntityConflict(conflict, 'keep_local')}
                >
                  Keep local
                </button>
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold cursor-pointer"
                  onClick={() => void resolveEntityConflict(conflict, 'accept_remote')}
                >
                  Accept remote
                </button>
              </div>
            </section>
          );
        })}

        {/* Group Summary Card */}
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
                  <p className="text-xl sm:text-2xl font-black text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                    ₹0.00
                  </p>
                  <p className="text-[11px] font-semibold text-slate-500">Settled up</p>
                </div>
              )}
            </div>
          </div>

          {/* Export Report Action Row */}
          <div className="pt-2.5 border-t border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
              Detailed trip audit, individual shares & settlement instructions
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

        {/* Prominent Primary "Add Group Expense" Action Card */}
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
                  Record a shared bill, dinner split, travel fare, or grocery expense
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

        {/* Group Members Bar with Email / Re-invite / Identity Correction controls */}
        <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-slate-500" />
              <span>Group Members ({visibleGroupMemberIds.length})</span>
            </span>
            {!isMutationsLocked && (
              <div className="flex flex-wrap items-center gap-1.5">
                {groupUser?.uid && groupUser.uid !== 'user_me' && activeMembers.some(m => m.role !== 'admin') && (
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
                  <span>{isAddingMember ? 'Adding…' : 'Create new contact and add'}</span>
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
                  const name = localMemberDisplay(mId);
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
              const name = localMemberDisplay(mId);
              const phone = getMemberPhone(mId, debts, activeMembers);
              const activeMem = activeMembers.find((m) => m.uid === mId || m.memberId === mId);
              const status = activeMem?.status ?? 'active';
              const isPending = status === 'pending';
              const isRemoved = status === 'removed';
              const isLeft = status === 'left';
              const isMe = mId === currentMemberId;
              return (
                <div
                  key={mId}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                    isMe
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                      : isPending
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                      : isRemoved || isLeft
                      ? 'bg-slate-100 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 opacity-80'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black text-white shrink-0 ${
                      isMe ? 'bg-emerald-600' : isPending ? 'bg-amber-500' : isRemoved || isLeft ? 'bg-slate-400' : 'bg-slate-500'
                    }`}
                  >
                    {name[0]?.toUpperCase() || 'M'}
                  </div>
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="truncate max-w-[120px] font-bold">{name}</span>
                      {activeMem?.role === 'admin' && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                          Admin
                        </span>
                      )}
                      {status === 'active' && Boolean(activeMem?.uid && activeMem.uid !== 'user_me') && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                          Registered
                        </span>
                      )}
                      {status === 'active' && !Boolean(activeMem?.uid && activeMem.uid !== 'user_me') && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded-md bg-slate-500/15 text-slate-600 dark:text-slate-300 font-bold">
                          Local
                        </span>
                      )}
                      {isPending && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded-md bg-amber-500/20 text-amber-700 dark:text-amber-300 font-bold tracking-wider">
                          Not Joined
                        </span>
                      )}
                      {isRemoved && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded-md bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold">
                          Removed
                        </span>
                      )}
                      {isLeft && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded-md bg-slate-500/20 text-slate-600 dark:text-slate-300 font-bold">
                          Left
                        </span>
                      )}
                    </div>
                    {activeMem?.email && (
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-[160px]">
                        {activeMem.email}
                      </span>
                    )}
                    {phone && <span className="text-[10px] text-slate-400 font-mono tracking-tight">{phone}</span>}
                    {activeMem?.upiId && <span className="text-[10px] text-slate-400 font-mono tracking-tight">{activeMem.upiId}</span>}
                  </div>
                  {!isMutationsLocked && isPending && (
                    <>
                      <button
                        type="button"
                        onClick={() => setEmailEditTarget({ memberId: mId, displayName: name, email: activeMem?.email || '' })}
                        className="p-1 text-amber-700 dark:text-amber-300 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors cursor-pointer shrink-0 flex items-center gap-1 text-[10px] font-bold"
                        title={activeMem?.email ? `Edit assigned Gmail for ${name}` : `Assign Gmail for ${name}`}
                      >
                        <Mail className="w-3 h-3" />
                        <span>{activeMem?.email ? 'Email' : '+Email'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleShareMemberInvitation(phone)}
                        className="p-1 text-amber-600 hover:text-amber-700 dark:text-amber-400 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors cursor-pointer shrink-0 flex items-center gap-1 text-[10px] font-bold"
                        title={`Send invitation link to ${name}`}
                      >
                        <Share2 className="w-3 h-3" />
                        <span>Invite</span>
                      </button>
                    </>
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

            {!isMutationsLocked && (
              <button
                type="button"
                onClick={() => setIsAddMemberOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-semibold text-emerald-600 dark:text-emerald-400 border border-dashed border-emerald-300 dark:border-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>+ Member</span>
              </button>
            )}
          </div>
          </div>}
        </div>

        {/* Segmented Tabs: Transactions vs Balances */}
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
            <span>Balances & Settle Up ({displayTransfers.length})</span>
          </button>
        </div>

        {!isLoadingGroupDetail && (historyNeedsRecovery || historySyncUnresolved) && (
          <div role="status" className="text-xs text-amber-700 dark:text-amber-400">
            {historySyncUnresolved && <p>Expense history sync is incomplete. Some records may still be waiting to download.</p>}
            {historyNeedsRecovery && <p>Some expenses need recovery before they can be included in transactions and balances.</p>}
          </div>
        )}

        {/* TAB 1: TRANSACTIONS LIST */}
        {activeTab === 'transactions' && (
          <div className="space-y-2.5">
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
              memberOptions={scopedGroupMemberIds.map((memberId) => ({ id: memberId, label: localMemberDisplay(memberId) }))}
              sort={expenseSort}
              onSortChange={setExpenseSort}
              filteredCount={filteredTransactionCount}
              totalCount={thisGroupExpenses.length + activeSettlements.length}
            />
            {thisGroupExpenses.length + activeSettlements.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-800">
                <Receipt className="w-8 h-8 text-slate-400 mx-auto mb-2 opacity-50" />
                <p className="text-sm font-bold text-slate-700 dark:text-slate-300">{isLoadingGroupDetail ? 'Loading expenses…' : hasUnverifiedHistory ? 'No verified expenses available' : 'No expenses recorded yet'}</p>
                <p className="text-xs text-slate-500 mt-1">Tap &quot;Add Group Expense&quot; below to split your first bill</p>
              </div>
            ) : filteredTransactionCount === 0 ? <div className="p-8 text-center text-xs text-slate-500">No transactions match these filters. <button type="button" onClick={() => { setExpenseSearch(''); setExpenseFrom(''); setExpenseTo(''); setExpenseTimeline('all'); setExpenseMember(''); setExpenseType('all'); setExpenseSort('newest'); }} className="font-bold text-emerald-600 dark:text-emerald-400 hover:underline">Clear filters</button></div> : (
              filteredHistoryRows.slice(0, visibleExpenseCount).map((item, index, rows) => {
                if (item.kind === 'settlement') {
                  const settlement = item.row;
                  return <React.Fragment key={settlement.id}>
                    {expenseSort === 'newest' || expenseSort === 'oldest' ? (index === 0 || rows[index - 1].row.date !== settlement.date) && <div className="sticky top-0 z-10 py-1.5 px-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-white/95 dark:bg-slate-900/95 backdrop-blur">{formatDate(settlement.date)}</div> : null}
                    <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"><div className="min-w-0"><p className="text-xs font-bold text-slate-900 dark:text-white truncate">{localMemberDisplay(settlement.payerUID)} → {localMemberDisplay(settlement.receiverUID)}</p><p className="text-[11px] text-slate-500">Settlement · {formatDate(settlement.date)}{settlement.note ? ` · ${settlement.note}` : ''}</p></div><span className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">{formatPaiseINR(settlement.amountPaise)}</span></div>
                  </React.Fragment>;
                }
                const exp = item.row;
                const payerName = exp.payers?.length
                  ? exp.payers.map(payer => localMemberDisplay(payer.uid)).join(', ')
                  : localMemberDisplay(exp.paidBy);
                const mySplits = exp.splits.filter(split => resolveLegacyMember(split.memberId) === currentMemberId);
                const mySharePaise = mySplits.reduce((sum, split) => sum + rupeesToPaise(split.amount), 0);
                const myPaidPaise = exp.payers
                  ? exp.payers.reduce((sum, payer) => sum + (resolveMember(payer.uid) === currentMemberId ? payer.amountPaise : 0), 0)
                  : resolveLegacyMember(exp.paidBy) === currentMemberId ? rupeesToPaise(exp.totalAmount) : 0;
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
                          <span>Paid by <strong className="font-semibold text-slate-700 dark:text-slate-300">{payerName}</strong></span>
                          <span>•</span>
                          <span>{formatDate(exp.date)}</span>
                        </p>
                      </div>
                    </div>

                    {/* Amount & Share info */}
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <p className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                          {formatINR(exp.totalAmount)}
                        </p>
                        {mySplits.length > 0 || myPaidPaise > 0 ? (
                          <p className={`text-[11px] font-bold tabular-nums ${
                            myNetPaise > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}>
                            {myNetPaise > 0 ? `You lent ${formatPaiseINR(myNetPaise)}` : `Your share ${formatPaiseINR(mySharePaise)}`}
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-400">Not involved</p>
                        )}
                      </div>

                      {/* WhatsApp quick share button & Sync Globe Badge */}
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
                          className="p-2 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded-xl transition-colors"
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
            {/* Member Net Summary Strip */}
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
                    <p className={`text-xs font-black tabular-nums mt-0.5 ${
                      m.net > 0 ? 'text-emerald-600 dark:text-emerald-400' : m.net < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'
                    }`}>
                      {m.net > 0 ? `+${formatINR(m.net)}` : m.net < 0 ? `-${formatINR(Math.abs(m.net))}` : '₹0.00'}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* Transfers / Settle Up Recommendations */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  Suggested Settlements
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
                            <span className="text-xs font-bold text-slate-900 dark:text-white">
                              {trans.fromName}
                            </span>
                            <span className="text-xs text-slate-400">owes</span>
                            <span className="text-xs font-bold text-slate-900 dark:text-white">
                              {trans.toName}
                            </span>
                          </div>
                          {isUserInvolved && (
                            <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
                              {userIsDebtor ? 'You need to pay' : 'You are receiving this'}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Right Action & Amount */}
                      <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                        <span className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                          {formatINR(trans.amount)}
                        </span>

                        {!isMutationsLocked && (
                          <div className="flex items-center gap-1.5">
                            {/* Settle Up Action */}
                            {canRecordSettlement && isUserInvolved && <button
                              type="button"
                              onClick={() => handleOpenSettleModal(trans)}
                              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 shadow-xs transition-colors cursor-pointer"
                            >
                              <span>Settle Up</span>
                            </button>}

                            {/* WhatsApp Reminder Share */}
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

            {/* Recorded Settlements List (Deletable cleanly only from Split Expenses) */}
            {activeSettlements.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-300">Recorded Settlements</p>
                  <span className="text-[11px] text-slate-400">
                    Managed here · synced with Passbook &amp; Debts
                  </span>
                </div>
                <div className="space-y-2">
                  {[...activeSettlements]
                    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
                    .map((s) => {
                      const payerName =
                        s.payerName ||
                        localMemberDisplay(s.payerUID);
                      const receiverName =
                        s.receiverName ||
                        localMemberDisplay(s.receiverUID);
                      const displayDate = s.date || toInputDate(new Date(s.createdAt || Date.now()));
                      const isConfirming = confirmDeleteSettlementId === s.id;

                      const uid = groupUser?.uid ?? 'user_me';
                      const postingKey = groupPostingKey(uid, group.id, 'settlement', s.id);
                      const isDebtLedgerAdjustment = transactions.some(tx => tx.groupPostingKey === postingKey && tx.groupSettlementAdjustmentPaise !== undefined);
                      const isSelfParty = s.payerUID === currentMemberId || s.receiverUID === currentMemberId;
                      const localLink = groupSettlementLinks?.[postingKey];
                      const linkedTx = transactions.find(
                        tx =>
                          (localLink?.transactionId && tx.id === localLink.transactionId) ||
                          ((tx.groupPostingKey === postingKey || tx.groupSettlementId === s.id) &&
                            (tx.isHistoricalGroupPayment || tx.linkedExistingSettlement)),
                      );
                      const isPassbookLinked = Boolean(linkedTx || localLink);
                      const isDiscrepancy = Boolean(linkedTx?.tags?.includes('SharedSettlementDiffers'));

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
                              {isDebtLedgerAdjustment && <span>Debt Ledger adjustment</span>}
                              {s.note && (
                                <>
                                  <span>•</span>
                                  <span className="truncate max-w-[200px]">{s.note}</span>
                                </>
                              )}
                            </p>
                            {isDiscrepancy && (
                              <span className="inline-flex items-center gap-1 mt-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 px-1.5 py-0.5 rounded-md border border-amber-200 dark:border-amber-800/60">
                                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                Settlement differs from linked Passbook entry
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 flex-wrap">
                            <span className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                              {formatPaiseINR(s.amountPaise)}
                            </span>

                            {!isMutationsLocked && s.status === 'confirmed' && isSelfParty && !isDebtLedgerAdjustment && (
                              <button
                                type="button"
                                onClick={() => setLinkSettlementTarget(s)}
                                className={`min-h-[36px] px-2.5 py-1 rounded-xl text-[11px] font-bold flex items-center gap-1 border transition-colors cursor-pointer ${
                                  isDiscrepancy
                                    ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800/70'
                                    : isPassbookLinked
                                    ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                    : 'bg-sky-50 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60 hover:bg-sky-100'
                                }`}
                                title={
                                  isDiscrepancy
                                    ? 'Shared settlement differs from linked Passbook entry. Click to review.'
                                    : 'Attribute to a local account or link an existing Passbook transaction'
                                }
                              >
                                {isDiscrepancy ? <AlertTriangle className="w-3 h-3" /> : <Link2 className="w-3 h-3" />}
                                <span>
                                  {isDiscrepancy
                                    ? 'Differs · Review'
                                    : linkedTx?.linkedExistingSettlement || localLink?.mode === 'existing_tx'
                                    ? 'Linked Tx'
                                    : isPassbookLinked
                                    ? 'Account Linked'
                                    : 'Link Account / Tx'}
                                </span>
                              </button>
                            )}

                            {!isMutationsLocked && canRecordSettlement && isSelfParty && (
                              isConfirming ? (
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
                                  title="Delete settlement (updates group & Passbook)"
                                  className="p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )
                            )}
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
      {showHistoryScrollTop && <button type="button" onClick={() => historyScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })} className="fixed right-4 bottom-[calc(6rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] z-30 w-10 h-10 rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg flex items-center justify-center" aria-label="Scroll to top" title="Scroll to top"><ArrowUp className="w-4 h-4" /></button>}

      {/* Bottom Floating CTA Button: "Add Group Expense" */}
      {!isMutationsLocked && (
        <div className="pt-3 pb-8 sm:pb-4 px-4 border-t border-slate-100 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shrink-0 modal-bottom-actions z-20 shadow-lg">
          <button
            type="button"
            onClick={() => {
              setEditingExpense(null);
              setIsAddExpenseOpen(true);
            }}
            className="w-full py-3.5 px-4 rounded-full sm:rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm flex items-center justify-center gap-2 shadow-xl shadow-emerald-600/20 active:scale-[0.99] transition-all cursor-pointer"
          >
            <Plus className="w-5 h-5 stroke-[2.5]" />
            <span>Add Group Expense</span>
          </button>
        </div>
      )}

      {isEditGroupOpen && canEditGroup && (
        <EditGroupModal
          key={group.id}
          name={group.name}
          logoDataUrl={group.logoDataUrl}
          onClose={() => setIsEditGroupOpen(false)}
          onSave={async changes => {
            await updateGroup(group.id, changes);
            showToast('Group details saved', 'success');
          }}
        />
      )}

      {/* Canonical Group Settlement Modal */}
      {canonicalSettleTarget && group && (
        <CanonicalGroupSettlementModal
          isOpen={Boolean(canonicalSettleTarget)}
          onClose={() => setCanonicalSettleTarget(null)}
          groupId={group.id}
          groupName={group.name}
          members={activeMembers}
          selfMemberId={currentMemberId}
          payerMemberId={canonicalSettleTarget.fromId}
          receiverMemberId={canonicalSettleTarget.toId}
          initialAmountRupees={canonicalSettleTarget.initialAmountRupees}
          onSwitchToLinkExisting={existingSettlement => {
            setCanonicalSettleTarget(null);
            setLinkSettlementTarget(existingSettlement);
          }}
        />
      )}

      {/* Personal Bank / Existing Transaction Link Modal for Recorded / Remote Settlements */}
      {linkSettlementTarget && group && (
        <SettlementBankLinkModal
          isOpen={Boolean(linkSettlementTarget)}
          onClose={() => setLinkSettlementTarget(null)}
          groupId={group.id}
          groupName={group.name}
          settlement={linkSettlementTarget}
          members={activeMembers}
          selfMemberId={currentMemberId}
          uid={groupUser?.uid ?? 'user_me'}
        />
      )}

      {/* Selected Expense Detail Sheet */}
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
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl"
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
              <div className="flex justify-between items-center">
                <span className="text-slate-500">Paid by:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right">
                  {(selectedExpenseForView.payers?.filter(p => p.amountPaise > 0).length ?? 0) > 1
                    ? selectedExpenseForView.payers!
                        .filter(p => p.amountPaise > 0)
                        .map(p => `${localMemberDisplay(p.uid)} (${formatINR(paiseToRupees(p.amountPaise))})`)
                        .join(', ')
                    : localMemberDisplay(selectedExpenseForView.paidBy)}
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

            {/* Split breakdown */}
            <div className="space-y-1.5">
              <p className="text-xs font-bold text-slate-600 dark:text-slate-400">Member Breakdown:</p>
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {selectedExpenseForView.splits.map((s) => (
                  <div key={s.memberId} className="flex justify-between text-xs py-1 px-2 rounded-lg bg-slate-50 dark:bg-slate-800/40">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {localMemberDisplay(s.memberId)}
                    </span>
                    <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                      {formatINR(s.amount)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Action buttons */}
            <div className="pt-2 space-y-2">
              {selectedExpenseHasDepartedMember && !isMutationsLocked && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    Includes a departed or removed member; their settled share is locked so this expense cannot be deleted.
                  </span>
                </div>
              )}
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
                      disabled={selectedExpenseHasDepartedMember}
                      title={
                        selectedExpenseHasDepartedMember
                          ? 'Cannot delete historical expenses involving departed or removed members'
                          : 'Delete expense'
                      }
                      onClick={() => setConfirmDeleteExpense(true)}
                      className={`py-2.5 px-3 rounded-xl font-bold text-xs flex items-center gap-1 ${
                        selectedExpenseHasDepartedMember
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 cursor-not-allowed opacity-60'
                          : 'bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 hover:bg-rose-100 cursor-pointer'
                      }`}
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

      {/* Add Member to Group Modal (FEATURE 8) */}
      {isAddMemberOpen && (
        <div
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-xs animate-in fade-in"
          onClick={() => setIsAddMemberOpen(false)}
        >
          <div className="absolute inset-0 flex items-center justify-center keyboard-picker-viewport keyboard-aware-screen keyboard-aware-overlay">
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col min-h-0 max-h-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800 keyboard-form-heading shrink-0 px-5 pt-4">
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
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form id={keyboardFormId} onSubmit={handleAddMember} className="space-y-3 keyboard-aware-scroll overflow-y-auto overscroll-contain px-5 py-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Member Name
                </label>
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
                  Gmail Address (Optional — recommended for cloud invite)
                </label>
                <input
                  type="email"
                  value={newMemberEmail}
                  onChange={(e) => setNewMemberEmail(e.target.value)}
                  placeholder="e.g. friend@gmail.com"
                  className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isContactPickerSupported() ? (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const picked = await pickPhoneContacts({ multiple: false,
                          existingContactIds: importedDeviceContactIds(debts) });
                        if (picked.length > 0) {
                          const c = picked[0];
                          if (c.name) setNewMemberName(c.name);
                          if (c.mobile || c.rawPhone) setNewMemberPhone(c.mobile || c.rawPhone || '');
                          setNewMemberPhoneContactId(c.contactId || '');
                          if (c.email) setNewMemberEmail(c.email);
                          showToast(`Loaded "${c.name}" from phone contacts`, 'success');
                        }
                      } catch (err: any) {
                        showToast(
                          err?.message || 'Phone contact picker is unavailable here. Enter details manually.',
                          'info',
                        );
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold cursor-pointer"
                  >
                    Import Phone Contact
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Phone Contact Picker unavailable here — enter member name and optional Gmail or mobile manually.
                  </span>
                )}
                {(newMemberEmail.trim() || newMemberPhone.trim()) && (
                  <button
                    type="button"
                    onClick={() => {
                      const query = newMemberEmail.trim() || newMemberPhone.trim();
                      const res = discoverRegisteredMemberExact({
                        query,
                        verifiedEmailHint: newMemberEmail.trim() || undefined,
                        contacts: debts,
                        members: activeMembers,
                        excludeUid: groupUser?.uid,
                      });
                      if (res.status === 'matched') {
                        if (!newMemberName.trim()) setNewMemberName(res.candidate.displayName);
                        if (res.candidate.email) setNewMemberEmail(res.candidate.email);
                        if (res.candidate.mobile) setNewMemberPhone(res.candidate.mobile);
                        showToast(`Matched ${res.candidate.displayName}${res.candidate.email ? ` (${res.candidate.email})` : ''}`, 'success');
                      } else if (res.status === 'ambiguous') {
                        showToast(res.message, 'info');
                      } else {
                        showToast(res.message, 'info');
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold cursor-pointer"
                  >
                    Lookup Exact Match
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Phone (Optional)
                  </label>
                  <input
                    type="tel"
                    value={newMemberPhone}
                    onChange={(e) => setNewMemberPhone(e.target.value)}
                    placeholder="9876543210"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    UPI ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={newMemberUpi}
                    onChange={(e) => setNewMemberUpi(e.target.value)}
                    placeholder="name@upi"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {/* Optional: Pick from existing contacts not yet in this group */}
              {matchingContacts.length > 0 && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                  <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">
                    {memberNameQuery ? 'Matching contacts' : 'Existing contacts'}
                  </span>
                  <div className="max-h-32 overflow-y-auto space-y-1 divide-y divide-slate-100 dark:divide-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-800 p-1 bg-slate-50/50 dark:bg-slate-800">
                    {matchingContacts.map((contact) => (
                      <button
                        key={contact.id}
                        type="button"
                        disabled={isAddingMember}
                        onClick={() => handleAddExistingContact(contact.id)}
                        className="w-full p-2 flex items-center justify-between text-left hover:bg-white dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300 flex items-center justify-center text-[10px] font-bold shrink-0">
                            {contact.personName[0]?.toUpperCase()}
                          </div>
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                            {contact.personName}
                          </span>
                        </div>
                        <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                          + Add
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {addMemberMatches.length > 0 && <label className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                <input type="checkbox" checked={createDifferentMember} onChange={e => setCreateDifferentMember(e.target.checked)} />
                Create new contact — different person
              </label>}

            </form>
            <div className="flex items-center justify-end gap-2 keyboard-form-actions modal-bottom-actions px-4 py-3 text-xs">
              <button
                type="button"
                onClick={() => setIsAddMemberOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 rounded-xl"
              >
                Cancel
              </button>
              <button
                type="submit" form={keyboardFormId}
                disabled={!newMemberName.trim() || isAddingMember}
                className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl shadow-md transition-all active:scale-95 cursor-pointer flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4 stroke-[2.5]" />
                <span>Add Member</span>
              </button>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* Remove Member Double Confirmation Modal */}
      {memberToRemove && (
        <div className="fixed inset-0 z-70 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <UserPlus className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Remove Member?</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Remove <strong className="text-slate-700 dark:text-slate-200">{localMemberDisplay(memberToRemove)}</strong> from this group?
              </p>
            </div>
            {isSharedRemovalOrLeaveBlocked && (
              <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed text-left">
                Shared member removal is disabled in this release.
              </div>
            )}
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
                disabled={isSharedRemovalOrLeaveBlocked}
                onClick={handleConfirmRemoveMember}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer"
              >
                {isSharedRemovalOrLeaveBlocked ? 'Disabled on Spark' : 'Yes, Remove'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Assign / Edit Pending Member Gmail Modal */}
      {emailEditTarget && (
        <div
          className="fixed inset-0 z-70 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setEmailEditTarget(null)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Assign Gmail — {emailEditTarget.displayName}
              </h3>
              <button
                type="button"
                onClick={() => setEmailEditTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Setting a verified Gmail sends a targeted invite and prevents other accounts from claiming this pending slot. Leave blank to clear and keep name-only.
            </p>
            <input
              type="email"
              value={emailEditTarget.email}
              onChange={(e) => setEmailEditTarget(prev => prev ? { ...prev, email: e.target.value } : null)}
              placeholder="member@gmail.com"
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEmailEditTarget(null)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-500"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const trimmed = emailEditTarget.email.trim().toLowerCase();
                  if (trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
                    showToast('Enter a valid Gmail address or leave blank.', 'error');
                    return;
                  }
                  try {
                    await updateMemberEmail(group.id, emailEditTarget.memberId, trimmed || null);
                    showToast(trimmed ? `Assigned ${trimmed} to ${emailEditTarget.displayName}` : 'Cleared assigned email', 'success');
                    setEmailEditTarget(null);
                  } catch (err: any) {
                    showToast(err?.message || 'Failed to update member email', 'error');
                  }
                }}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl cursor-pointer"
              >
                Save Gmail
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Re-invite Departed / Removed Member Modal */}
      {reinviteTarget && (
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
                onClick={async () => {
                  const trimmed = reinviteTarget.email.trim().toLowerCase();
                  if (trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
                    showToast('Enter a valid Gmail address or leave email blank.', 'error');
                    return;
                  }
                  try {
                    await reinviteMember(group.id, reinviteTarget.memberId, {
                      email: trimmed || null,
                      displayName: reinviteTarget.displayName.trim() || undefined,
                    });
                    showToast(
                      trimmed
                        ? `Re-invite sent to ${trimmed}`
                        : `${reinviteTarget.displayName} reopened to pending. Share the secret link or joining code to rejoin.`,
                      'success',
                    );
                    setReinviteTarget(null);
                  } catch (err: any) {
                    showToast(err?.message || 'Failed to re-invite member', 'error');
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
      {isIdentityModalOpen && (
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
                          {localMemberDisplay(m.memberId)} {m.email ? `(${m.email})` : `(${m.status})`}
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
                          {localMemberDisplay(m.memberId)} {m.email ? `(${m.email})` : ''}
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

      {/* Voluntary Leave Group Confirmation Modal */}
      {isLeaveModalOpen && (
        <div
          className="fixed inset-0 z-70 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setIsLeaveModalOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-2xl border border-slate-200 dark:border-slate-800 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
              <LogOut className="w-6 h-6" />
            </div>
            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Leave {group.name}?</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {isSharedRemovalOrLeaveBlocked
                  ? 'Shared cloud departure is disabled in this release.'
                  : rupeesToPaise(userNetBalance) !== 0
                  ? `You must settle your remaining group balance (${formatINR(Math.abs(userNetBalance))}) before leaving.`
                  : 'Leaving permanently ends your membership and preserves your past contributions and allocations. You can rejoin only via a fresh invitation from an active member.'}
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsLeaveModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isLeavingGroup || isSharedRemovalOrLeaveBlocked || rupeesToPaise(userNetBalance) !== 0}
                onClick={async () => {
                  setIsLeavingGroup(true);
                  try {
                    await leaveGroup(group.id, currentMemberId);
                    showToast(`You left ${group.name}`, 'info');
                    setIsLeaveModalOpen(false);
                    onBack();
                  } catch (err: any) {
                    showToast(err?.message || 'Unable to leave group', 'error');
                  } finally {
                    setIsLeavingGroup(false);
                  }
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs rounded-xl cursor-pointer"
              >
                {isLeavingGroup ? 'Leaving...' : isSharedRemovalOrLeaveBlocked ? 'Departure Disabled' : 'Leave Group'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Group Report & Export Modal (PDF, Excel/CSV, WhatsApp) */}
      <GroupReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        group={group}
        expenses={thisGroupExpenses}
        balances={balances}
        settlementHistory={activeSettlements}
        activeMembers={activeMembers}
        debts={debts}
        categories={categories}
        userProfileName={userProfile?.name || 'You'}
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
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Verifying group invitation…
                </p>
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
                  Anyone with Google Sign-In can join <strong>{constantCreds.groupName}</strong> using either the link or code below. Both stay constant for this group even when shared by any member.
                </p>

                {/* Constant Joining Code */}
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

                {/* Constant Secret Link */}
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

      {/* Group Native Intent Share Modal (z-[999]) */}
      <GroupShareModal
        isOpen={shareModalState.isOpen}
        onClose={() => setShareModalState({ isOpen: false })}
        group={group}
        expense={shareModalState.expense}
        settlement={shareModalState.settlement}
        members={activeMembers}
      />

      <DeleteGroupModal
        group={rawGroup ?? null}
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        onDeleted={() => onBack()}
        platform={Capacitor.isNativePlatform() ? 'android' : 'web'}
      />
    </div>
  );
};
