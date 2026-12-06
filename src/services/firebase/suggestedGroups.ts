/**
 * Targeted Smart Group Discovery (Batch 2).
 *
 * Uses strictly targeted Firestore reads for:
 *  1) UID-indexed memberships under `users/{uid}/groupIndex` (e.g. device restoration)
 *  2) Verified Google-email slot invitations under `emailSlotInvites`
 *
 * Unverified mobile numbers NEVER authorize membership or trigger group suggestions,
 * and terminal, deleted, departed, or tombstoned groups are filtered out.
 */

import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  where,
} from 'firebase/firestore';
import type { EmailSlotInvite } from '../../types/groupExpense';
import { getCurrentUID } from './authService';
import { getFirestoreDB } from './firebaseConfig';

export interface SuggestedGroupCandidate {
  groupId: string;
  groupName: string;
  source: 'uid_index' | 'email_invite';
  role?: string;
  inviteId?: string;
  invitedByName?: string;
  slotDisplayName?: string;
  isReinvite?: boolean;
  updatedAt?: number;
}

export interface SuggestedGroupIndexEntry {
  groupId: string;
  groupName?: string;
  role?: string;
  joinedAt?: number;
}

export interface SuggestedGroupDiscoveryReaders {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  existingLocalGroupIds: Set<string>;
  blockedTombstoneGroupIds: Set<string>;
  readUidGroupIndex: () => Promise<SuggestedGroupIndexEntry[]>;
  readEmailSlotInvites: (normalizedEmail: string) => Promise<EmailSlotInvite[]>;
  readGroupDoc: (groupId: string) => Promise<Record<string, unknown> | null>;
}

function isOpenActiveCloudGroup(groupData: Record<string, unknown> | null): boolean {
  if (!groupData) return false;
  const deletionStatus = typeof groupData.deletionStatus === 'string' ? groupData.deletionStatus : 'active';
  return (
    groupData.isDeleted !== true &&
    groupData.isTerminal !== true &&
    groupData.isArchived !== true &&
    deletionStatus === 'active'
  );
}

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isFinite(ms) && ms >= 0) return ms;
  }
  return undefined;
}

export async function discoverSuggestedGroupsWithReaders(
  params: SuggestedGroupDiscoveryReaders,
): Promise<SuggestedGroupCandidate[]> {
  const {
    uid,
    email,
    emailVerified = false,
    existingLocalGroupIds,
    blockedTombstoneGroupIds,
    readUidGroupIndex,
    readEmailSlotInvites,
    readGroupDoc,
  } = params;

  if (!uid || uid === 'user_me') {
    return [];
  }

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const [uidEntries, emailInvites] = await Promise.all([
    readUidGroupIndex().catch(() => [] as SuggestedGroupIndexEntry[]),
    emailVerified && normalizedEmail
      ? readEmailSlotInvites(normalizedEmail).catch(() => [] as EmailSlotInvite[])
      : Promise.resolve([] as EmailSlotInvite[]),
  ]);

  const rawByGroupId = new Map<string, SuggestedGroupCandidate>();

  for (const entry of uidEntries) {
    if (!entry.groupId || existingLocalGroupIds.has(entry.groupId) || blockedTombstoneGroupIds.has(entry.groupId)) {
      continue;
    }
    rawByGroupId.set(entry.groupId, {
      groupId: entry.groupId,
      groupName: entry.groupName?.trim() || 'Shared Group',
      source: 'uid_index',
      role: entry.role || 'member',
      updatedAt: entry.joinedAt,
    });
  }

  for (const invite of emailInvites) {
    if (!invite.groupId || invite.status !== 'active') continue;
    if (invite.email.trim().toLowerCase() !== normalizedEmail) continue;
    if (existingLocalGroupIds.has(invite.groupId) || blockedTombstoneGroupIds.has(invite.groupId)) {
      continue;
    }
    if (!rawByGroupId.has(invite.groupId)) {
      rawByGroupId.set(invite.groupId, {
        groupId: invite.groupId,
        groupName: invite.groupName?.trim() || 'Shared Group',
        source: 'email_invite',
        inviteId: invite.id,
        invitedByName: invite.invitedByName,
        slotDisplayName: invite.displayName,
        isReinvite: Boolean(invite.isReinvite),
        updatedAt: invite.updatedAt,
      });
    }
  }

  if (rawByGroupId.size === 0) return [];

  const verified = await Promise.all(
    Array.from(rawByGroupId.values()).map(async (candidate): Promise<SuggestedGroupCandidate | null> => {
      const groupData = await readGroupDoc(candidate.groupId).catch(() => null);
      if (!isOpenActiveCloudGroup(groupData)) return null;

      const memberUIDs = Array.isArray(groupData?.memberUIDs)
        ? groupData!.memberUIDs.filter((v): v is string => typeof v === 'string')
        : [];
      const departedMemberUIDs = Array.isArray(groupData?.departedMemberUIDs)
        ? groupData!.departedMemberUIDs.filter((v): v is string => typeof v === 'string')
        : [];

      if (departedMemberUIDs.includes(uid)) {
        return null;
      }

      if (candidate.source === 'uid_index') {
        if (!memberUIDs.includes(uid)) {
          return null;
        }
      } else if (memberUIDs.includes(uid)) {
        // Already an active member on cloud; promote as uid_index restoration candidate
        return {
          groupId: candidate.groupId,
          groupName: typeof groupData?.name === 'string' && groupData.name.trim() ? groupData.name.trim() : candidate.groupName,
          source: 'uid_index',
          updatedAt: toTimestampMs(groupData?.updatedAt) ?? candidate.updatedAt,
        };
      }

      return {
        ...candidate,
        groupName: typeof groupData?.name === 'string' && groupData.name.trim() ? groupData.name.trim() : candidate.groupName,
        updatedAt: toTimestampMs(groupData?.updatedAt) ?? candidate.updatedAt,
      };
    }),
  );

  return verified
    .filter((item): item is SuggestedGroupCandidate => item !== null)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function fetchSuggestedGroupsFromCloud(params: {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  existingLocalGroupIds: Set<string>;
  blockedTombstoneGroupIds: Set<string>;
}): Promise<SuggestedGroupCandidate[]> {
  const db = getFirestoreDB();
  if (!db || !params.uid || params.uid === 'user_me' || getCurrentUID() !== params.uid) {
    return [];
  }

  return discoverSuggestedGroupsWithReaders({
    ...params,
    readUidGroupIndex: async () => {
      const snapshot = await getDocsFromServer(collection(db, 'users', params.uid, 'groupIndex'));
      return snapshot.docs.map((row) => {
        const d = row.data() as Record<string, unknown>;
        return {
          groupId: row.id,
          groupName: typeof d.groupName === 'string' ? d.groupName : undefined,
          role: typeof d.role === 'string' ? d.role : 'member',
          joinedAt: toTimestampMs(d.joinedAt),
        };
      });
    },
    readEmailSlotInvites: async (normalizedEmail) => {
      const q = query(
        collection(db, 'emailSlotInvites'),
        where('email', '==', normalizedEmail),
        where('status', '==', 'active'),
      );
      const snapshot = await getDocsFromServer(q);
      return snapshot.docs.map((row) => {
        const d = row.data() as Record<string, unknown>;
        return {
          id: String(d.id || row.id),
          groupId: String(d.groupId || ''),
          groupName: typeof d.groupName === 'string' ? d.groupName : 'Shared Group',
          memberId: String(d.memberId || ''),
          email: String(d.email || normalizedEmail),
          displayName: String(d.displayName || 'Member'),
          invitedByUid: String(d.invitedByUid || ''),
          invitedByName: typeof d.invitedByName === 'string' ? d.invitedByName : 'Group Member',
          status: (d.status as EmailSlotInvite['status']) || 'active',
          isReinvite: Boolean(d.isReinvite),
          createdAt: toTimestampMs(d.createdAt) ?? Date.now(),
          updatedAt: toTimestampMs(d.updatedAt) ?? Date.now(),
        };
      });
    },
    readGroupDoc: async (groupId) => {
      const snap = await getDocFromServer(doc(db, 'groups', groupId)).catch(() => null);
      if (!snap || !snap.exists()) return null;
      return snap.data() as Record<string, unknown>;
    },
  });
}
