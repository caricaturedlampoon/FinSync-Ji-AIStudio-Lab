/**
 * FinSync - Member Removal Notices Service
 * Writes and listens to /users/{uid}/removalNotices/{groupId} without exposing user directories.
 */

import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import type { MemberRemovalNotice } from '../../types/groupExpense';
import { getFirestoreDB } from './firebaseConfig';
import { getCurrentUID } from './authService';

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    if (Number.isSafeInteger(ms) && ms >= 0) return ms;
  }
  return undefined;
}

export async function publishMemberRemovalNotice(
  db: Firestore,
  notice: Omit<MemberRemovalNotice, 'acknowledgedAt'>,
): Promise<void> {
  if (!notice.removedUid || notice.removedUid === 'user_me') return;
  const ref = doc(db, 'users', notice.removedUid, 'removalNotices', notice.groupId);
  await setDoc(ref, {
    groupId: notice.groupId,
    groupName: notice.groupName || 'Group',
    memberId: notice.memberId,
    removedUid: notice.removedUid,
    removedByUid: notice.removedByUid,
    removedByName: notice.removedByName || 'Admin',
    removedAt: notice.removedAt,
  });
}

export function subscribeRemovalNotices(
  uid: string,
  onNotices: (notices: MemberRemovalNotice[]) => void,
): () => void {
  const db = getFirestoreDB();
  if (!db || !uid || uid === 'user_me') {
    onNotices([]);
    return () => {};
  }
  const colRef = collection(db, 'users', uid, 'removalNotices');
  return onSnapshot(
    colRef,
    (snapshot) => {
      const notices: MemberRemovalNotice[] = snapshot.docs.map((row) => {
        const data = row.data() as Record<string, unknown>;
        return {
          groupId: String(data.groupId || row.id),
          groupName: typeof data.groupName === 'string' ? data.groupName : 'Group',
          memberId: String(data.memberId || ''),
          removedUid: String(data.removedUid || uid),
          removedByUid: String(data.removedByUid || ''),
          removedByName: typeof data.removedByName === 'string' && data.removedByName.trim() ? data.removedByName : 'Group Organizer',
          removedAt: toTimestampMs(data.removedAt) ?? Date.now(),
        };
      });
      notices.sort((a, b) => b.removedAt - a.removedAt);
      onNotices(notices);
    },
    () => {
      onNotices([]);
    },
  );
}

export async function dismissRemovalNotice(groupId: string): Promise<void> {
  const db = getFirestoreDB();
  const uid = getCurrentUID();
  if (!db || !uid || uid === 'user_me') return;
  await deleteDoc(doc(db, 'users', uid, 'removalNotices', groupId));
}
