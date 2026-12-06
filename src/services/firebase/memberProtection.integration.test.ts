import 'fake-indexeddb/auto';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import {
  collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer, getFirestore,
} from 'firebase/firestore';
import { IndexedDbGroupExpenseRepository } from '../../groupExpenseRepository/indexedDbRepository';
import type { OutboxOperation } from '../../groupExpenseRepository/domain';
import { claimConstantInvitation } from './constantInvitation';
import { captureMemberProtection } from './memberProtection';
import { publishExpenseOperation } from './expensePublication';
import { publishConstantInvitation } from './constantInvitation';
import { publishGroupRelatedOperation } from './groupPublication';
import { runOutboxCycle } from './outboxWorker';

const projectId = 'demo-finsync-task001b3-capture';
const authHost = '127.0.0.1:9099';
const firestoreHost = '127.0.0.1:8085';

if (process.env.GCLOUD_PROJECT !== projectId ||
    process.env.FIRESTORE_EMULATOR_HOST !== firestoreHost ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== authHost) {
  throw new Error('Run via firebase emulators:exec --project demo-finsync-task001b3-capture with loopback Auth and Firestore.');
}

const denied = { code: 'permission-denied' };

test('member protection capture handles empty, typical and multi-chunk histories', { timeout: 300_000 }, async () => {
  const suffix = crypto.randomUUID().replaceAll('-', '');
  const apps: Array<{ db: ReturnType<typeof getFirestore>; app: ReturnType<typeof initializeApp> }> = [];
  const repos: IndexedDbGroupExpenseRepository[] = [];

  async function client(label: string) {
    const app = initializeApp({ projectId, apiKey: 'fake-api-key', appId: '1:001b3:capture' }, label + suffix);
    const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://' + authHost, { disableWarnings: true });
    const db = getFirestore(app);
    connectFirestoreEmulator(db, '127.0.0.1', 8085);
    const email = label + suffix + '@example.test';
    const signedIn = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
      sub: label + suffix, email, email_verified: true, name: label,
    })));
    await import('firebase/firestore').then(({ setDoc }) => setDoc(doc(db, 'users', signedIn.user.uid), {
      uid: signedIn.user.uid, email, emailVerified: true, displayName: label,
      mobile: '9876543210', registrationCompleted: true,
    }));
    apps.push({ app, db });
    return { db, uid: signedIn.user.uid, email };
  }

  async function publishAll(repo: IndexedDbGroupExpenseRepository, owner: Awaited<ReturnType<typeof client>>, groupId: string) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const count = await runOutboxCycle(repo, owner.uid, async (op: OutboxOperation) => {
        await publishGroupRelatedOperation(owner.db, op, (await repo.getGroup(groupId))?.publicationIntent);
        await repo.acknowledgeOutboxOperation({
          operationId: op.id, acknowledgementId: op.id, leaseOwner: op.leaseOwner!, leaseToken: op.leaseToken!,
        });
      });
      if (count === 0) return;
    }
    throw new Error('Capture fixture publication did not drain.');
  }

  async function scenario(label: string, expenseCount: number, descriptionSize: number) {
    const owner = await client(label + '-owner');
    const target = await client(label + '-target');
    const groupId = 'capture-' + label + '-' + suffix;
    const targetMemberId = 'target-' + label;
    const now = Date.now();
    const actor = {
      localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid,
      actorMemberId: 'owner', deviceId: 'capture-test',
    };
    const repo = new IndexedDbGroupExpenseRepository({ databaseName: groupId });
    repos.push(repo);
    await repo.createGroupWithAdminMember(
      { id: groupId, name: 'Capture ' + label, currency: 'INR', createdAt: now, updatedAt: now },
      { id: 'owner', groupId, displayName: 'Owner', role: 'admin', status: 'active', accountUid: owner.uid, createdAt: now, updatedAt: now },
      actor,
    );
    await repo.createMember({
      id: targetMemberId, groupId, displayName: 'Target', role: 'member', status: 'pending',
      accountUid: null, email: target.email, createdAt: now, updatedAt: now,
    }, actor);
    const token = 'capturelink' + suffix + label;
    const accessCode = 'CAP' + suffix.slice(0, 8).toUpperCase();
    await repo.requestGroupPublication(groupId, owner.uid);
    await publishAll(repo, owner, groupId);
    const publishedGroup = await getDocFromServer(doc(owner.db, 'groups', groupId));
    assert.equal(publishedGroup.exists(), true);
    const credentialOperation = {
      id: 'capture_credentials_' + label + '_' + suffix,
      groupId, entityKind: 'invitation', entityId: groupId, operationKind: 'invitation.credentials',
      baseRevision: 0, resultRevision: 1, parentOperationIds: [], dependencyOperationIds: [],
      localIdentityId: owner.uid, authenticatedUploaderUid: owner.uid, deviceId: 'capture-test',
      createdAt: now, payloadHash: '0'.repeat(64),
      payload: { groupId, inviteToken: token, accessCode }, status: 'pending', attemptCount: 0,
    } as OutboxOperation;
    assert.equal(credentialOperation.entityId, credentialOperation.groupId);
    assert.equal(credentialOperation.payload.groupId, credentialOperation.groupId);
    assert.match(token, /^[A-Za-z0-9]{20,64}$/);
    assert.match(accessCode, /^[A-Z0-9]{6,16}$/);
    assert.ok(credentialOperation.authenticatedUploaderUid && credentialOperation.payloadHash);
    await publishConstantInvitation(owner.db, credentialOperation);
    const credential = await getDocFromServer(doc(owner.db, 'groupAccessCredentials', token));
    assert.equal(credential.exists(), true);
    assert.deepEqual(await claimConstantInvitation(
      target.db, { kind: 'link', key: token }, groupId,
      { uid: target.uid, email: target.email, displayName: 'Target' }, targetMemberId,
    ), { memberId: targetMemberId });

    for (let index = 0; index < expenseCount; index += 1) {
      const created = await repo.createExpense({
        expense: {
          id: 'expense-' + index, groupId, title: 'Balanced ' + index, description: 'x'.repeat(descriptionSize),
          currency: 'INR', amountPaise: 1, splitMode: 'exact', date: '2026-01-01',
          createdAt: now + index + 1, updatedAt: now + index + 1,
        },
        payers: [{ memberId: targetMemberId, displayName: 'Target', amountPaise: 1 }],
        splits: [{ memberId: targetMemberId, displayName: 'Target', amountPaise: 1 }],
      }, actor);
      const operation = (await repo.listPendingOutbox({ limit: 10 })).items.find(
        item => item.id === created.expense.causalHeadOperationIds[0],
      );
      assert.ok(operation);
      await publishExpenseOperation(owner.db, operation);
      await repo.acknowledgeOutboxOperation({
        operationId: operation.id, acknowledgementId: operation.id,
        leaseOwner: (operation as OutboxOperation).leaseOwner!, leaseToken: (operation as OutboxOperation).leaseToken!,
      });
    }

    const capture = await captureMemberProtection(owner.db, {
      groupId, memberId: targetMemberId, removedUid: target.uid, operationId: 'capture-' + label + '-' + suffix,
    });
    assert.equal(capture.manifest.state, 'staging');
    assert.equal(capture.manifest.protectedEntityCount, expenseCount);
    assert.equal(capture.manifest.chunkCount, capture.chunks.length);
    const storedChunks = await Promise.all(capture.chunks.map(async chunk =>
      (await getDocFromServer(doc(capture.protectionRef, 'chunks', chunk.chunkId))).exists()));
    assert.ok(storedChunks.every(Boolean));
    await assert.rejects(
      getDocFromServer(doc(target.db, 'groups', groupId, 'memberProtections', capture.manifest.protectionId)),
      denied,
    );

    const retry = await captureMemberProtection(owner.db, {
      groupId, memberId: targetMemberId, removedUid: target.uid, operationId: capture.manifest.removalOperationId,
    });
    assert.equal(retry.manifest.protectedDigest, capture.manifest.protectedDigest);
    assert.equal(retry.manifest.chunkCount, capture.manifest.chunkCount);
    return { entityCount: capture.manifest.protectedEntityCount, chunkCount: capture.manifest.chunkCount };
  }

  try {
    const empty = await scenario('empty', 0, 0);
    const typical = await scenario('typical', 1, 0);
    const large = await scenario('large', 60, 12_000);
    assert.deepEqual(empty, { entityCount: 0, chunkCount: 0 });
    assert.deepEqual(typical, { entityCount: 1, chunkCount: 1 });
    assert.ok(large.entityCount === 60 && large.chunkCount > 1);
  } finally {
    for (const repo of repos) repo.close();
    for (const { db, app } of apps) {
      await import('firebase/firestore').then(({ terminate }) => terminate(db)).catch(() => {});
      await deleteApp(app);
    }
  }
});
