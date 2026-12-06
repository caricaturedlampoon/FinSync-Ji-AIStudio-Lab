/** Authenticated discovery. Group mutations go through IndexedDB and its outbox. */
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocFromServer,
  getDocsFromServer,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type { GroupExpenseRepository } from '../../groupExpenseRepository/repository';
import type { SharedGroup } from '../../types/groupExpense';
import { requireSharedGroupSession } from './authService';
import { getFirestoreDB } from './firebaseConfig';

export interface GroupOperationResult {
  groupId: string;
  status: 'synced' | 'pending' | 'failed';
  errorCode?: string;
  errorMessage?: string;
}

export async function getGroup(groupId: string): Promise<SharedGroup | null> {
  const db = getFirestoreDB();
  if (!db) return null;
  try {
    await requireSharedGroupSession();
    const snapshot = await getDocFromServer(doc(db, 'groups', groupId));
    return snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } as SharedGroup : null;
  } catch {
    return null;
  }
}

export async function getGroupCloudStatus(
  groupId: string,
): Promise<{ status: 'active' | 'terminal' | 'missing' | 'error'; group: SharedGroup | null }> {
  const db = getFirestoreDB();
  if (!db) return { status: 'error', group: null };
  try {
    await requireSharedGroupSession();
    const snapshot = await getDocFromServer(doc(db, 'groups', groupId));
    if (!snapshot.exists()) return { status: 'missing', group: null };
    const data = snapshot.data() as SharedGroup & { isTerminal?: boolean };
    const group = { ...data, id: snapshot.id } as SharedGroup;
    return { status: data.isTerminal === true ? 'terminal' : 'active', group };
  } catch {
    return { status: 'error', group: null };
  }
}

export async function getUserGroups(uid: string): Promise<Array<{ groupId: string; role: string }>> {
  const db = getFirestoreDB();
  if (!db || !uid || !await requireSharedGroupSession(uid).catch(() => null)) return [];
  const snapshot = await getDocsFromServer(collection(db, 'users', uid, 'groupIndex'));
  return snapshot.docs.map(row => ({ groupId: row.id, role: String(row.data().role ?? 'member') }));
}

export async function removeUserGroupIndex(uid: string, groupId: string): Promise<void> {
  const db = getFirestoreDB();
  if (!db || !uid || !await requireSharedGroupSession(uid).catch(() => null)) return;
  await deleteDoc(doc(db, 'users', uid, 'groupIndex', groupId)).catch(() => {});
}

export async function softDeleteGroupInCloud(
  groupId: string,
  params: { deletedAt: number; deletedByName: string },
): Promise<void> {
  const db = getFirestoreDB();
  if (!db) return;
  const session = await requireSharedGroupSession().catch(() => null);
  if (!session) return;
  const { uid } = session;

  const groupRef = doc(db, 'groups', groupId);
  const groupSnap = await getDocFromServer(groupRef).catch(() => null);
  if (!groupSnap || !groupSnap.exists()) return;

  const data = groupSnap.data() as Record<string, unknown>;
  if (
    data.isTerminal === true ||
    (typeof data.deletionStatus === 'string' && data.deletionStatus !== 'active')
  ) {
    return;
  }

  const inviteToken = typeof data.inviteToken === 'string' && data.inviteToken ? data.inviteToken : undefined;
  const accessCode = typeof data.accessCode === 'string' && data.accessCode ? data.accessCode : undefined;

  if (data.isDeleted !== true) {
    const patch: Record<string, unknown> = {
      isDeleted: true,
      deletedAt: params.deletedAt,
      deletedBy: uid,
      deletedByName: (params.deletedByName || 'Member').trim().slice(0, 100),
      updatedAt: params.deletedAt,
    };
    if (inviteToken) patch.inviteTokenStatus = 'revoked';
    if (accessCode) patch.accessCodeStatus = 'revoked';
    await updateDoc(groupRef, patch);
  }

}

export async function restoreGroupInCloud(
  repo: GroupExpenseRepository,
  groupId: string,
  uid: string | undefined,
): Promise<void> {
  const db = getFirestoreDB();
  if (!db || !uid || uid === 'user_me') {
    throw new Error('Sign in and connect to Firebase to restore this shared group.');
  }
  await requireSharedGroupSession(uid);

  await repo.initialize();
  const localGroup = await repo.getGroup(groupId);

  const groupRef = doc(db, 'groups', groupId);
  const groupSnap = await getDocFromServer(groupRef);

  if (!groupSnap.exists()) {
    throw new Error('This shared group was not found on the server.');
  }
  const data = groupSnap.data() as Record<string, unknown>;
  if (data.isTerminal === true || (typeof data.deletionStatus === 'string' && data.deletionStatus !== 'active')) {
    throw new Error('This group was permanently closed on the server and cannot be restored.');
  }

  const batch = writeBatch(db);
  if (data.isDeleted === true) {
    const restoredAt = Math.max(Date.now(), localGroup?.updatedAt ?? Date.now());
    const patch: Record<string, unknown> = {
      isDeleted: false,
      deletedAt: deleteField(),
      deletedBy: deleteField(),
      deletedByName: deleteField(),
      isArchived: false,
      archivedAt: deleteField(),
      updatedAt: restoredAt,
    };
    if (typeof data.inviteToken === 'string' && data.inviteToken) {
      patch.inviteTokenStatus = 'active';
    }
    if (typeof data.accessCode === 'string' && data.accessCode) {
      patch.accessCodeStatus = 'active';
    }
    const legacyKeys = [data.inviteToken, data.accessCode].filter((key): key is string => typeof key === 'string' && !!key);
    // Older versions also revoked the lookup documents when the group was deleted.
    await Promise.all(legacyKeys.map(async key => {
      const snapshot = await getDocFromServer(doc(db, 'groupAccessCredentials', key));
      const credential = snapshot.data();
      if (credential?.groupId === groupId && !credential.invitationId && credential.status === 'revoked') {
        batch.update(snapshot.ref, { status: 'active', updatedAt: serverTimestamp() });
      }
    }));
    batch.update(groupRef, patch);
  }

  const groupName = typeof data.name === 'string' && data.name.trim()
    ? data.name.trim()
    : (localGroup?.name || 'Group');

  const indexRef = doc(db, 'users', uid, 'groupIndex', groupId);
  const existingIndexSnap = await getDocFromServer(indexRef);
  const existingIndexRole = existingIndexSnap?.exists() ? existingIndexSnap.data()?.role : undefined;
  const resolvedRole: 'admin' | 'member' = data.createdBy === uid
    ? 'admin'
    : existingIndexRole === 'admin'
    ? 'admin'
    : 'member';

  batch.set(indexRef, {
    groupId,
    groupName,
    role: resolvedRole,
    ...(existingIndexSnap?.exists() && existingIndexSnap.data()?.joinedAt
      ? { joinedAt: existingIndexSnap.data()?.joinedAt }
      : { joinedAt: serverTimestamp() }),
  }, { merge: true });
  await batch.commit();
}
