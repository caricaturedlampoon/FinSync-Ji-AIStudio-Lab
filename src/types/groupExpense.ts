/**
 * FinSync Multi-User Group Expenses - Complete Type Definitions
 * All monetary values are stored as integer PAISE (₹1,250.50 = 125050 paise)
 * to eliminate floating-point arithmetic errors in financial calculations.
 */

// ─── Paise Conversion Utilities ────────────────────────────────────────────

/** Convert rupees (float) to integer paise. e.g. 1250.50 → 125050 */
export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

/** Convert integer paise to rupees (float). e.g. 125050 → 1250.50 */
export function paiseToRupees(paise: number): number {
  return paise / 100;
}

/** Format integer paise as INR string. e.g. 125050 → "₹1,250.50" */
export function formatPaiseINR(paise: number): string {
  const rupees = paiseToRupees(paise);
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(rupees);
  } catch {
    return `₹${rupees.toFixed(2)}`;
  }
}

// ─── Group Member Roles & Status ───────────────────────────────────────────

export type GroupMemberRole = 'admin' | 'member';
export type GroupMemberStatus = 'pending' | 'active' | 'removed' | 'left';

export interface GroupMember {
  memberId: string; // Stable internal member ID within group
  uid: string | null; // Firebase UID (null for pending members who haven't linked Google Sign-In)
  displayName: string;
  email?: string | null;
  phone?: string | null; // Primary mobile number identifier
  upiId?: string | null; // Optional UPI VPA identifier (e.g. name@upi)
  photoURL?: string | null;
  role: GroupMemberRole;
  status: GroupMemberStatus;
  isGuest?: boolean;
  joinedAt: number; // server timestamp (epoch ms)
  invitedBy?: string; // UID of inviter
  leftAt?: number;
  removedAt?: number;
  cloudDeletionConsentAt?: number;
  reinvitedAt?: number;
  reinvitedBy?: string;
  revision?: number;
  lastModified?: number;
  syncStatus?: SyncStatus;
  detailedSyncStatus?: DetailedSyncState;
  syncError?: string;
  dirty?: boolean;
}

// ─── Shared Group ──────────────────────────────────────────────────────────

export interface SharedGroup {
  id: string; // Firestore document ID
  name: string;
  logoDataUrl?: string | null;
  description?: string;
  imageURL?: string;
  avatarColor?: string;
  currency: string; // 'INR' default
  createdBy: string; // UID
  createdAt: number; // server timestamp (epoch ms)
  updatedAt: number;
  memberUIDs: string[]; // array of UIDs for quick membership check
  memberIds?: string[];
  memberCount: number;
  totalExpensesPaise: number; // cached aggregate
  isArchived: boolean;
  isDeleted: boolean;
  deletedAt?: number;
  deletedBy?: string;
  deletedByName?: string;
  // Independent access credentials
  accessCode?: string;
  accessCodeUpdatedAt?: number;
  accessCodeStatus?: 'active' | 'revoked';
  inviteToken?: string;
  inviteTokenUpdatedAt?: number;
  inviteTokenStatus?: 'active' | 'revoked';
  revision?: number;
  lastModified?: number;
  syncStatus?: SyncStatus;
  detailedSyncStatus?: DetailedSyncState;
  syncError?: string;
  conflictCount?: number;
  dirty?: boolean;
  cloudDeletedMemberUIDs?: string[];
  departedMemberUIDs?: string[];
  departedMemberIds?: string[];
  isTerminal?: boolean;
  terminalClosedAt?: number;
  terminalClosedBy?: string;
  terminalReason?: string;
  deletionStatus?: 'active' | 'terminal' | 'cleanup_in_progress' | 'cleanup_complete';
  cleanupStatus?: 'pending' | 'partial' | 'cleanup_in_progress' | 'cleanup_complete';
  cleanupLease?: {
    ownerUid: string;
    leaseId: string;
    fenceToken: number;
    acquiredAt: number;
    expiresAt: number;
  };
  publicationState?: 'local_only' | 'publication_pending' | 'published';
}

// ─── Expense Split Types ───────────────────────────────────────────────────

export type GroupSplitMode = 'equal' | 'exact' | 'percentage' | 'shares' | 'adjustment';

export interface ExpensePayer {
  uid: string; // memberId or UID
  displayName: string;
  amountPaise: number; // how much this person paid
}

export interface ExpenseSplit {
  uid: string; // memberId or UID
  displayName: string;
  amountPaise: number; // how much this person owes
  percentage?: number; // only for percentage mode
  shares?: number; // only for shares mode
  adjustmentPaise?: number; // signed paise delta for adjustment mode
}

export interface SharedExpense {
  id: string; // Firestore document ID
  groupId: string;
  title: string;
  amountPaise: number; // total expense amount in paise
  currency: string;
  payers: ExpensePayer[]; // who paid (supports multiple payers)
  splits: ExpenseSplit[]; // who owes what
  splitMode: GroupSplitMode;
  date: string; // YYYY-MM-DD
  time?: string; // HH:mm AM/PM
  categoryId?: string;
  categoryName?: string;
  categoryIcon?: string;
  description?: string;
  receiptURL?: string;
  createdBy: string; // UID
  createdAt: number; // server timestamp
  updatedAt: number;
  lastModifiedBy?: string; // UID
  isDeleted: boolean;
  deletedBy?: string;
  deletedAt?: number;
  // Local-only personal ledger attribution read from IndexedDB payment operations
  accountId?: string;
  includeMyShareInPersonal?: boolean;
  // Offline sync metadata
  syncStatus?: SyncStatus;
  detailedSyncStatus?: DetailedSyncState;
  syncError?: string;
  localId?: string; // client-generated ID for offline creation
  idempotencyKey?: string;
  revision?: number;
  lastModified?: number;
  dirty?: boolean;
}

// ─── Settlements ───────────────────────────────────────────────────────────

export type SettlementStatus = 'proposed' | 'confirmed' | 'rejected' | 'reversed';
export type SettlementClassification = 'payment' | 'non_cash_adjustment';

export interface SettlementRecord {
  id: string; // Firestore document ID
  groupId: string;
  payerUID: string; // who is paying (the debtor)
  payerName: string;
  receiverUID: string; // who is receiving (the creditor)
  receiverName: string;
  amountPaise: number;
  currency: string;
  status: SettlementStatus;
  classification?: SettlementClassification;
  date: string; // YYYY-MM-DD
  note?: string;
  createdBy: string; // UID who initiated
  createdAt: number;
  updatedAt: number;
  confirmedBy?: string; // UID of receiver who confirmed
  confirmedAt?: number;
  rejectedBy?: string;
  rejectedAt?: number;
  rejectionReason?: string;
  syncStatus?: SyncStatus;
  detailedSyncStatus?: DetailedSyncState;
  syncError?: string;
  localId?: string;
  idempotencyKey?: string;
  revision?: number;
  lastModified?: number;
  dirty?: boolean;
}

// ─── Group Invitations ─────────────────────────────────────────────────────

export type InvitationStatus = 'active' | 'expired' | 'revoked' | 'redeemed' | 'max_reached';

export interface GroupInvitation {
  id: string; // Firestore document ID (or token)
  token: string; // unguessable random token
  tokenHash?: string; // secure hash of token
  protocolVersion?: 2;
  /** Only member IDs and display labels are disclosed by the link. */
  slots?: Record<string, string>;
  groupId: string;
  groupName: string;
  targetMemberId: string; // memberId inside groups/{groupId}/members/{memberId}
  targetMemberName: string;
  targetMemberPhone?: string | null;
  createdByUID: string; // UID of admin who generated
  createdByName: string;
  createdAt: number;
  expiresAt: number; // epoch ms (e.g. 7 days)
  maxUses: number; // 1 for targeted invitation
  currentUses: number;
  status: InvitationStatus;
  allowedEmail?: string | null; // optional restricted Google email
  redeemedByUID?: string | null;
  redeemedAt?: number | null;
  assignRole?: GroupMemberRole;
}

export interface SharedInvitationClaim {
  uid: string;
  groupId: string;
  memberId: string;
  token: string;
  email: string;
  status: 'pending' | 'approved' | 'rejected' | 'completed';
  role?: GroupMemberRole;
}

export interface GroupAccessCredential {
  credentialKey: string;
  credentialType: 'link' | 'code';
  groupId: string;
  groupName: string;
  createdByUID: string;
  status: 'active' | 'revoked';
  pendingSlots?: Record<string, string>;
  pendingSlotEmailHashes?: Record<string, string>;
  invitationId?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface EmailSlotInvite {
  id: string;
  groupId: string;
  groupName?: string;
  memberId: string;
  email: string;
  displayName: string;
  invitedByUid: string;
  invitedByName: string;
  status: 'active' | 'claimed' | 'declined' | 'revoked' | 'expired';
  isReinvite?: boolean;
  nonce?: string;
  createdAt: number;
  updatedAt: number;
  claimedByUid?: string | null;
  claimedAt?: number | null;
  declinedByUid?: string | null;
  declinedAt?: number | null;
}

export interface IdentityCorrectionRequest {
  id: string;
  groupId: string;
  mode?: 'transfer' | 'swap';
  sourceMemberId: string;
  sourceDisplayName: string;
  sourceUid: string | null;
  sourceEmail?: string | null;
  targetMemberId?: string | null;
  targetUid?: string | null;
  targetEmail: string;
  targetDisplayName?: string;
  requestedByUid: string;
  requestedByMemberId: string;
  requiresApproval: boolean;
  approvedByUid?: string | null;
  approvedByMemberId?: string | null;
  approvedByUids?: string[];
  status: 'pending' | 'approved' | 'rejected' | 'completed' | 'cancelled';
  hasFinancialHistory: boolean;
  baseFinancialRevision: number;
  baseMembershipRevision: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  completedByUid?: string | null;
  rejectionReason?: string;
}

export interface MemberRemovalNotice {
  groupId: string;
  groupName?: string;
  memberId: string;
  removedUid: string;
  removedByUid: string;
  removedByName?: string;
  removedAt: number;
  acknowledgedAt?: number;
}

// ─── Group Activity Log ────────────────────────────────────────────────────

export type ActivityType =
  | 'group_created'
  | 'group_updated'
  | 'group_archived'
  | 'group_unarchived'
  | 'group_deleted'
  | 'group_restored'
  | 'group_terminal_closed'
  | 'member_added_pending'
  | 'member_joined'
  | 'member_left'
  | 'member_removed'
  | 'member_reinvited'
  | 'member_email_updated'
  | 'member_role_changed'
  | 'identity_correction_requested'
  | 'identity_correction_approved'
  | 'identity_correction_rejected'
  | 'identity_corrected'
  | 'expense_created'
  | 'expense_updated'
  | 'expense_deleted'
  | 'settlement_created'
  | 'settlement_updated'
  | 'settlement_deleted'
  | 'settlement_confirmed'
  | 'settlement_rejected'
  | 'invitation_created'
  | 'invitation_revoked'
  | 'invitation_redeemed';

export interface GroupActivity {
  id: string;
  groupId: string;
  type: ActivityType;
  actorUID: string;
  actorName: string;
  actorMemberId?: string;
  targetUID?: string;
  targetName?: string;
  description: string;
  metadata?: Record<string, any>;
  createdAt: number;
}

// ─── Offline Sync Queue ────────────────────────────────────────────────────

export type SyncStatus = 'pending' | 'syncing' | 'synced' | 'failed';

export type DetailedSyncState =
  | 'saved_locally'
  | 'pending_sync'
  | 'synchronizing'
  | 'synchronized'
  | 'temporarily_failed'
  | 'rejected'
  | 'conflicted';

export const DETAILED_SYNC_LABELS: Record<DetailedSyncState, string> = {
  saved_locally: 'Saved locally',
  pending_sync: 'Pending synchronization',
  synchronizing: 'Synchronizing',
  synchronized: 'Synchronized',
  temporarily_failed: 'Temporarily failed',
  rejected: 'Rejected',
  conflicted: 'Conflicted',
};

export type SyncOperationType =
  | 'create_group'
  | 'update_group'
  | 'delete_group'
  | 'archive_group'
  | 'add_pending_member'
  | 'add_member'
  | 'remove_member'
  | 'update_member_role'
  | 'correct_member_identity'
  | 'create_expense'
  | 'update_expense'
  | 'delete_expense'
  | 'create_settlement'
  | 'update_settlement'
  | 'delete_settlement'
  | 'confirm_settlement'
  | 'reject_settlement'
  | 'create_invitation'
  | 'revoke_invitation'
  | 'redeem_invitation';

export interface PendingSyncOperation {
  id: string; // unique operation ID (uuid)
  operationType: SyncOperationType;
  entityId: string; // ID of the target entity
  groupId: string;
  userUID: string;
  payload: any; // operation-specific data
  idempotencyKey: string; // prevent duplicate execution
  createdAt: number; // epoch ms
  retryCount: number;
  maxRetries: number;
  status: SyncStatus;
  lastError?: string;
  lastAttemptAt?: number;
}

// ─── Member Balance (Paise-based) ──────────────────────────────────────────

export interface MemberBalancePaise {
  uid: string; // memberId or UID
  displayName: string;
  totalPaidPaise: number;
  totalOwedPaise: number;
  netBalancePaise: number; // positive = owed money, negative = owes money
  settledOutgoingPaise: number; // settlements paid out
  settledIncomingPaise: number; // settlements received
}

export interface SimplifiedSettlement {
  fromUID: string;
  fromName: string;
  toUID: string;
  toName: string;
  amountPaise: number;
}

// ─── Group Balance Summary ─────────────────────────────────────────────────

export interface GroupBalanceSummary {
  groupId: string;
  totalExpensesPaise: number;
  memberBalances: MemberBalancePaise[];
  suggestedSettlements: SimplifiedSettlement[];
  calculatedAt: number;
}

// ─── Local Group Cache ─────────────────────────────────────────────────────

export interface CachedGroupData {
  group: SharedGroup;
  members: GroupMember[];
  expenses: SharedExpense[];
  settlements: SettlementRecord[];
  balanceSummary?: GroupBalanceSummary;
  lastSyncedAt: number;
}

// ─── Personal Finance Link ─────────────────────────────────────────────────

export interface PersonalExpenseLink {
  groupExpenseId: string;
  groupId: string;
  personalTransactionId: string;
  mySharePaise: number; // only user's share, not full amount
  linkedAt: number;
}

// ─── Notification Preferences for Groups ───────────────────────────────────

export interface GroupNotificationPreferences {
  newExpense: boolean;
  expenseModified: boolean;
  expenseDeleted: boolean;
  newSettlement: boolean;
  settlementConfirmed: boolean;
  memberJoined: boolean;
  memberLeft: boolean;
  groupUpdated: boolean;
}

export const DEFAULT_GROUP_NOTIFICATION_PREFS: GroupNotificationPreferences = {
  newExpense: true,
  expenseModified: true,
  expenseDeleted: true,
  newSettlement: true,
  settlementConfirmed: true,
  memberJoined: true,
  memberLeft: false,
  groupUpdated: false,
};

// ─── Expense Categories for Groups ─────────────────────────────────────────

export const GROUP_EXPENSE_CATEGORIES = [
  { id: 'grp_food', name: 'Food & Dining', icon: 'UtensilsCrossed', color: '#f59e0b' },
  { id: 'grp_transport', name: 'Transport', icon: 'Car', color: '#3b82f6' },
  { id: 'grp_shopping', name: 'Shopping', icon: 'ShoppingBag', color: '#ec4899' },
  { id: 'grp_entertainment', name: 'Entertainment', icon: 'Film', color: '#8b5cf6' },
  { id: 'grp_groceries', name: 'Groceries', icon: 'ShoppingCart', color: '#10b981' },
  { id: 'grp_utilities', name: 'Utilities', icon: 'Zap', color: '#f97316' },
  { id: 'grp_rent', name: 'Rent & Housing', icon: 'Home', color: '#6366f1' },
  { id: 'grp_travel', name: 'Travel & Trips', icon: 'Plane', color: '#06b6d4' },
  { id: 'grp_medical', name: 'Medical', icon: 'Heart', color: '#ef4444' },
  { id: 'grp_gifts', name: 'Gifts', icon: 'Gift', color: '#d946ef' },
  { id: 'grp_other', name: 'Other', icon: 'MoreHorizontal', color: '#64748b' },
] as const;

export type GroupExpenseCategoryId = typeof GROUP_EXPENSE_CATEGORIES[number]['id'];
