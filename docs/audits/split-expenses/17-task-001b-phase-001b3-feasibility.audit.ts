import 'fake-indexeddb/auto';

import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getFirestore, setDoc, writeBatch } from 'firebase/firestore';
import { IndexedDbGroupExpenseRepository } from '../../../src/groupExpenseRepository/indexedDbRepository';
import { encodeExpenseDocument } from '../../../src/services/firebase/expenseWire';

const projectId = 'demo-finsync-task001b3';
const authHost = '127.0.0.1:9099';
const firestoreHost = '127.0.0.1:8085';

assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, authHost);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, firestoreHost);

function checks(count: number) {
  return Array.from({ length: count }, (_, index) =>
    'exists(/databases/$(database)/documents/fixtures/$(id)/chunks/c' + index + ')',
  ).join(' && ');
}

// These reduced rules measure the number of distinct chunk reads available to
// a manifest decision. The test provisions only the isolated demo project.
const rules = [
  "rules_version = '2';",
  'service cloud.firestore { match /databases/{database}/documents {',
  'function signedIn() { return request.auth != null && request.auth.token.email_verified == true; }',
  'match /fixtures/{id}/chunks/{chunk} { allow create: if signedIn(); }',
  'match /fixtures/{id}/results/finalize {',
  'allow create: if signedIn() && (',
  "request.resource.data.count == 3 ? " + checks(3) + ' :',
  "request.resource.data.count == 10 ? " + checks(10) + ' :',
  "request.resource.data.count == 11 ? " + checks(11) + ' : false);',
  '} } }',
].join('\n');

const rulesResponse = await fetch('http://' + firestoreHost + '/emulator/v1/projects/' + projectId + ':securityRules', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ rules: { files: [{ name: '001b3-feasibility.rules', content: rules }] } }),
});
assert.equal(rulesResponse.ok, true, await rulesResponse.clone().text());
const rulesResult = await rulesResponse.json() as { issues?: Array<{ severity: string }> };
assert.deepEqual((rulesResult.issues ?? []).filter(issue => issue.severity === 'ERROR'), []);

const app = initializeApp({ projectId, apiKey: 'demo-api-key', appId: '1:001b3:web:feasibility' });
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://' + authHost, { disableWarnings: true });
const db = getFirestore(app);
connectFirestoreEmulator(db, '127.0.0.1', 8085);
const signedIn = await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
  sub: 'phase-001b3-feasibility', email: 'phase001b3@example.test', email_verified: true, name: 'Feasibility',
})));
const runId = Date.now().toString(36);
const repo = new IndexedDbGroupExpenseRepository({ databaseName: 'task001b3-feasibility-' + runId });

async function probe(count: number, available: number) {
  const fixture = runId + '-' + count + '-' + available;
  const batch = writeBatch(db);
  for (let index = 0; index < available; index += 1) {
    batch.set(doc(db, 'fixtures', fixture, 'chunks', 'c' + index), { sequence: index });
  }
  await batch.commit();
  try {
    await setDoc(doc(db, 'fixtures', fixture, 'results', 'finalize'), { count });
    return { count, available, outcome: 'allowed' };
  } catch (error) {
    const diagnostic = error as { code?: string; message?: string };
    assert.equal(diagnostic.code, 'permission-denied');
    return { count, available, outcome: 'denied', diagnostic: diagnostic.message };
  }
}

async function measure() {
  const groupId = 'audit-group-' + runId;
  const createdAt = 1764547200000;
  const uid = signedIn.user.uid;
  const actor = { actorMemberId: 'member-0', localIdentityId: uid, authenticatedUploaderUid: uid, deviceId: 'audit-device' };
  await repo.initialize();
  await repo.createGroupWithAdminMember(
    { id: groupId, name: 'Shared meal', currency: 'INR', createdAt, updatedAt: createdAt },
    { id: 'member-0', groupId, displayName: 'Member 0', accountUid: uid, role: 'admin', status: 'active', createdAt, updatedAt: createdAt },
    actor,
  );
  const memberIds = Array.from({ length: 5 }, (_, index) => 'member-' + index);
  for (const [index, id] of memberIds.entries()) {
    if (index === 0) continue;
    await repo.createMember({ id, groupId, displayName: 'Member ' + index, role: 'member', status: 'pending', createdAt, updatedAt: createdAt }, actor);
  }
  const expenseId = 'shared-dinner-' + runId;
  await repo.createExpense({
    expense: { id: expenseId, groupId, amountPaise: 10000, currency: 'INR', title: 'Dinner and taxi', date: '2026-01-12', splitMode: 'exact', createdAt, updatedAt: createdAt },
    payers: [
      { memberId: memberIds[0], displayName: 'Member 0', amountPaise: 7000 },
      { memberId: memberIds[1], displayName: 'Member 1', amountPaise: 3000 },
    ],
    splits: memberIds.map((memberId, index) => ({ memberId, displayName: 'Member ' + index, amountPaise: 2000 })),
  }, actor);
  const operation = (await repo.listPendingOutbox({ limit: 100 })).items.find(row => row.entityId === expenseId);
  assert.ok(operation);
  const head = await encodeExpenseDocument(operation);
  assert.equal(head.payers.length, 2);
  assert.equal(head.splits.length, 5);
  assert.equal(head.payers.reduce((sum, row) => sum + Number(row.amountPaise), 0), 10000);
  assert.equal(head.splits.reduce((sum, row) => sum + Number(row.amountPaise), 0), 10000);
  const memberId = memberIds[2];
  const projection = {
    kind: 'expense', sourceFinancialRevision: 1, sourceOperationId: operation.id, receiptId: operation.id,
    memberId, membershipGeneration: 1, memberSplitPaise: 2000, memberPaidPaise: 0, head,
  };
  const sampleChunk = {
    schemaVersion: 1, protectionId: memberId + ':1', chunkId: 'c0', sequence: 0, totalChunks: 1,
    payloadDigest: '0'.repeat(64), entityCount: 1, entries: [projection],
  };
  const settlement = await repo.createSettlement({
    id: 'meal-settlement-' + runId, groupId, payerMemberId: memberId, receiverMemberId: memberIds[0],
    amountPaise: 2000, currency: 'INR', status: 'confirmed', date: '2026-01-13',
    createdAt: createdAt + 1, updatedAt: createdAt + 1,
  }, actor);
  const settlementOpId = settlement.causalHeadOperationIds[0];
  const settlementEntry = {
    kind: 'settlement', memberId, membershipGeneration: 1, sourceFinancialRevision: 2,
    sourceOperationId: settlementOpId, receiptId: settlementOpId, settlement,
  };
  const utf8 = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  return {
    canonicalSettlementJsonBytes: utf8(settlement),
    illustrativeSettlementEntryJsonBytes: utf8(settlementEntry),
    canonicalExpenseJsonBytes: utf8(head),
    illustrativeProtectionEntryJsonBytes: utf8(projection),
    illustrativeOneEntryChunkJsonBytes: utf8(sampleChunk),
    illustrative25EntryChunkJsonBytes: utf8({
      ...sampleChunk,
      entityCount: 25,
      entries: Array.from({ length: 25 }, (_, index) => ({
        ...projection, sourceFinancialRevision: index + 1, head: { ...head, id: head.id + '-' + index },
      })),
    }),
  };
}

try {
  const observations = [];
  for (const [count, available] of [[3, 3], [3, 2], [10, 10], [11, 11]]) {
    observations.push(await probe(count, available));
  }
  assert.deepEqual(observations.map(row => row.outcome), ['allowed', 'denied', 'allowed', 'denied']);
  assert.match(observations[3].diagnostic ?? '', /Service call error[\s\S]*\bc10\b/);
  console.log(JSON.stringify({ observations, bytes: await measure() }, null, 2));
} finally {
  repo.close();
  await deleteApp(app);
}
