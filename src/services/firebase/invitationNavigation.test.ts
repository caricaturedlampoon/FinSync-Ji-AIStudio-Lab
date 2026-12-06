import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as firestore from 'firebase/firestore';
import * as firebaseConfig from './firebaseConfig';
import * as repositories from '../../groupExpenseRepository/indexedDbRepository';
import { loadRegisteredProfileCache } from './userRegistration';

test('invitation navigation and registration use server confirmation for the current UID', async t => {
  const uid = 'active-member';
  const newUid = 'new-member';
  const groupId = 'shared-trip';
  const token = 'A'.repeat(28);
  const legacyToken = 'B'.repeat(28);
  const groupPath = 'groups/' + groupId;
  const secretPath = 'groupAccessCredentials/' + token;
  const group = {
    id: groupId, name: 'Shared trip', currency: 'INR', createdAt: 1_000, updatedAt: 2_000,
    memberUIDs: [uid], inviteToken: token, inviteTokenStatus: 'active', accessCodeStatus: 'active', deletionStatus: 'active',
  };
  const credential = {
    groupId, groupName: group.name, credentialType: 'link', credentialKey: token, invitationId: token, status: 'active',
  };
  const reads = new Map<string, Record<string, unknown> | Error>([[groupPath, group], [secretPath, credential]]);
  const permissionDenied = Object.assign(new Error('group not readable before joining'), { code: 'permission-denied' });
  const repo = new repositories.IndexedDbGroupExpenseRepository({ databaseName: crypto.randomUUID() });
  t.after(() => repo.close());
  let currentUid = uid;
  let afterRead: ((ref: string) => void) | undefined;
  const auth = { currentUser: { uid: newUid, email: 'new@example.invalid', emailVerified: true } };
  let finishProfileWrite: (() => void) | undefined;
  let profileWriteError: Error | undefined;

  t.mock.module('firebase/firestore', { namedExports: {
    ...firestore,
    doc: (_db: unknown, ...segments: string[]) => segments.join('/'),
    getDocFromServer: async (ref: string) => {
      const data = reads.get(ref);
      afterRead?.(ref);
      if (data instanceof Error) throw data;
      return { id: ref.split('/').at(-1), metadata: { hasPendingWrites: false }, exists: () => Boolean(data), data: () => data };
    },
    runTransaction: () => assert.fail('Resolving an invitation must never write membership'),
    setDoc: async (ref: string) => {
      assert.equal(ref, 'users/' + newUid);
      if (profileWriteError) throw profileWriteError;
      await new Promise<void>(resolve => { finishProfileWrite = resolve; });
    },
  } });
  t.mock.module(new URL('./firebaseConfig.ts', import.meta.url), { namedExports: {
    ...firebaseConfig, getFirestoreDB: () => ({}), getFirebaseAuth: () => auth,
  } });
  t.mock.module(new URL('./authService.ts', import.meta.url), { namedExports: {
    getCurrentUID: () => currentUid,
    getCurrentGroupUser: () => ({ uid: currentUid }),
    requireSharedGroupSession: async (expectedUid?: string) => {
      assert.equal(expectedUid, currentUid);
      return { uid: currentUid };
    },
  } });
  t.mock.module(new URL('../../groupExpenseRepository/indexedDbRepository.ts', import.meta.url), { namedExports: {
    ...repositories, getGlobalGroupRepository: () => repo,
  } });
  const { loadJoinTarget } = await import('./invitationService');
  const { syncRegisteredUserProfile } = await import('./userTracker');

  await t.test('opens a confirmed existing membership and prepares its local group', async () => {
    assert.deepEqual(await loadJoinTarget(token, uid), { mode: 'active_member', groupId });
    assert.equal((await repo.getGroup(groupId))?.name, group.name);
  });

  await t.test('hands a new invitee the credential with no access to private group contents', async () => {
    currentUid = newUid;
    reads.set(groupPath, permissionDenied);
    const target = await loadJoinTarget(token, newUid);
    assert.equal(target.mode, 'constant');
    assert.equal(target.mode === 'constant' && target.credentialKey, token);
    currentUid = uid;
    reads.set(groupPath, group);
  });

  await t.test('rejects closed groups, revoked credentials, and signed-in account changes', async () => {
    reads.set(groupPath, { ...group, isTerminal: true });
    await assert.rejects(loadJoinTarget(token, uid), /no longer active/);
    reads.set(groupPath, { ...group, inviteToken: legacyToken });
    await assert.rejects(loadJoinTarget(token, uid), /no longer active/);
    reads.set(groupPath, group);
    reads.set(secretPath, { ...credential, status: 'revoked' });
    await assert.rejects(loadJoinTarget(token, uid), /no longer active/);
    reads.set(secretPath, credential);
    afterRead = ref => { if (ref === groupPath) currentUid = newUid; };
    await assert.rejects(loadJoinTarget(token, uid), /signed-in account changed/);
    afterRead = undefined;
    currentUid = uid;
  });

  await t.test('preserves direct opening for a valid issued slot link', async () => {
    reads.set('groupInvitations/' + legacyToken, {
      id: legacyToken, token: legacyToken, groupId, protocolVersion: 2, slots: { slot: 'Member' },
      status: 'active', expiresAt: Date.now() + 60_000,
    });
    assert.deepEqual(await loadJoinTarget(legacyToken, uid), { mode: 'active_member', groupId });
  });

  await t.test('profile registration becomes resumable only after the server confirms it', async () => {
    const details = {
      uid: newUid, displayName: 'New member', email: auth.currentUser.email, emailVerified: true, mobile: '9876543210',
    };
    await assert.rejects(syncRegisteredUserProfile(details, { requireServerConfirmation: true }), /agree to the Terms/i);
    assert.equal(finishProfileWrite, undefined);
    assert.equal(loadRegisteredProfileCache(newUid), null);
    const save = () => syncRegisteredUserProfile(details, { requireServerConfirmation: true, legalAccepted: true });
    profileWriteError = new Error('offline');
    await assert.rejects(save(), /offline/);
    assert.equal(loadRegisteredProfileCache(newUid), null);
    profileWriteError = undefined;
    const pending = save();
    assert.equal(typeof finishProfileWrite, 'function');
    assert.equal(loadRegisteredProfileCache(newUid), null);
    finishProfileWrite!();
    assert.equal((await pending).registrationCompleted, true);
    assert.equal(loadRegisteredProfileCache(newUid)?.uid, newUid);
  });
});
