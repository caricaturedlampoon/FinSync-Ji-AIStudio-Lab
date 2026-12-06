import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import * as firestore from 'firebase/firestore';
import * as firebaseConfig from './firebaseConfig';
import {
  clearRegisteredProfileCache, getRegistrationBlockReason, isRegisteredIdentityComplete, loadRegisteredProfileCache,
} from './userRegistration';

test('registration acceptance uses the existing confirmed profile write on both platforms', async t => {
  const uid = 'legal-registration-user';
  const email = 'member@example.test';
  const fields = { name: 'Aarav Mehta', mobile: '9876543210', legalAccepted: false };
  const googleUser = {
    uid, email, emailVerified: true,
    getIdTokenResult: async () => ({ signInProvider: 'google.com', claims: { email, email_verified: true } }),
  };
  const auth = { currentUser: googleUser };
  const calls: string[] = [];
  const path = 'users/' + uid;
  let remote: Record<string, unknown> | undefined;
  let pendingSnapshot = false;
  let save: (() => void) | undefined;
  let writeError: Error | undefined;
  let waitForConfirmation = false;
  let latestWrite: Record<string, unknown> | undefined;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { Capacitor: { isNativePlatform: () => false } } });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  t.after(() => clearRegisteredProfileCache(uid));

  t.mock.module('firebase/firestore', { namedExports: {
    ...firestore,
    doc: (_db: object, ...segments: string[]) => segments.join('/'),
    getDoc: async (ref: string) => {
      assert.equal(ref, path);
      calls.push('read');
      return { exists: () => Boolean(remote), data: () => remote, metadata: { hasPendingWrites: pendingSnapshot } };
    },
    setDoc: async (ref: string, data: Record<string, unknown>, options: { merge?: boolean }) => {
      assert.equal(ref, path);
      assert.equal(options.merge, true);
      calls.push('write');
      latestWrite = data;
      if (writeError) throw writeError;
      if (waitForConfirmation) await new Promise<void>(resolve => { save = resolve; });
      remote = { ...remote, ...data };
    },
  } });
  t.mock.module(new URL('./firebaseConfig.ts', import.meta.url), { namedExports: {
    ...firebaseConfig, getFirestoreDB: () => ({}), getFirebaseAuth: () => auth,
  } });
  const { confirmGoogleRegistration } = await import('./authService');
  const { trackUserSignIn, fetchRegisteredUserProfile } = await import('./userTracker');

  await t.test('unchecked acceptance, an incorrect Google UID and invalid details write nothing', async () => {
    await assert.rejects(confirmGoogleRegistration(uid, fields), /agree to the Terms/i);
    await assert.rejects(confirmGoogleRegistration('different-uid', { ...fields, legalAccepted: true }), /same verified Google account/);
    await assert.rejects(confirmGoogleRegistration(uid, { ...fields, name: '', legalAccepted: true }), /full name/);
    await assert.rejects(confirmGoogleRegistration(uid, { ...fields, mobile: '+919876543210', legalAccepted: true }), /10-digit/);
    assert.deepEqual(calls, []);
    assert.equal(loadRegisteredProfileCache(uid), null);
  });

  await t.test('sign-in and hydration never promote valid draft fields to registered', async () => {
    remote = { uid, email, emailVerified: true, displayName: fields.name, mobile: fields.mobile, registrationCompleted: false };
    const profile = await trackUserSignIn({ uid, email, emailVerified: true, displayName: fields.name, mobile: fields.mobile });
    assert.equal(profile?.registrationCompleted, false);
    assert.equal((await fetchRegisteredUserProfile(uid))?.registrationCompleted, false);
    assert.equal('registrationCompleted' in (latestWrite ?? {}), false);
    const details = { uid, email, emailVerified: true, name: fields.name, profile: { mobile: fields.mobile } };
    assert.equal(isRegisteredIdentityComplete(details), false);
    assert.match(getRegistrationBlockReason(details)!, /complete registration/i);
    assert.deepEqual(calls.splice(0), ['read', 'write', 'read']);
  });

  await t.test('an unsuccessful or pending write leaves registration incomplete', async () => {
    const accepted = { ...fields, legalAccepted: true };
    writeError = new Error('server rejected the profile write');
    await assert.rejects(confirmGoogleRegistration(uid, accepted), /server rejected/);
    assert.equal(loadRegisteredProfileCache(uid)?.registrationCompleted, false);
    writeError = undefined;
    waitForConfirmation = true;
    const pending = confirmGoogleRegistration(uid, accepted);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(save);
    assert.equal(loadRegisteredProfileCache(uid)?.registrationCompleted, false);
    pendingSnapshot = true;
    remote = { ...remote, registrationCompleted: true };
    assert.equal((await fetchRegisteredUserProfile(uid))?.registrationCompleted, false);
    pendingSnapshot = false;
    const result = latestWrite!;
    save();
    const registered = await pending;
    assert.equal(registered.registrationCompleted, true);
    assert.equal(loadRegisteredProfileCache(uid)?.registrationCompleted, true);
    assert.equal(result.registrationCompleted, true);
    assert.deepEqual(Object.keys(result).sort(), [
      'accountStatus', 'displayName', 'email', 'emailVerified', 'mobile', 'registeredAt',
      'registrationCompleted', 'uid', 'updatedAt',
    ]);
    assert.deepEqual(calls.splice(0), ['write', 'write', 'read']);
    waitForConfirmation = false;
  });

  await t.test('an already registered profile survives normal sign-in and needs no new checkbox', async () => {
    const previousTime = loadRegisteredProfileCache(uid)?.registeredAt;
    const profile = await trackUserSignIn({ uid, email, emailVerified: true, displayName: fields.name });
    assert.equal(profile?.registrationCompleted, true);
    assert.equal(profile?.registeredAt, previousTime);
    assert.equal('registrationCompleted' in (latestWrite ?? {}), false);
    assert.equal('registeredAt' in (latestWrite ?? {}), false);
    assert.equal((await confirmGoogleRegistration(uid, fields)).registeredAt, previousTime);
    pendingSnapshot = true;
    assert.equal((await trackUserSignIn({ uid, email, emailVerified: true, displayName: fields.name }))?.registrationCompleted, true);
    pendingSnapshot = false;
    assert.deepEqual(calls.splice(0), ['read', 'write', 'write', 'read', 'write']);
  });
});

test('the authoritative website texts agree on publisher, contact, registration and browser deletion', async () => {
  for (const file of ['FinSync_Ji_Privacy_Policy.txt', 'FinSync_Ji_Terms_of_Service.txt']) {
    const body = await readFile(file, 'utf8');
    assert.match(body, /^FinSync Ji (?:Privacy Policy|Terms of Service)/);
    assert.match(body, /^Developer: Jitendra Singh$/m);
    assert.match(body, /^Support and grievance contact: caricaturedlampoon@gmail\.com$/m);
    assert.match(body, /https:\/\/finsyncji\.web\.app\/delete-account/);
    assert.match(body, /registered|registration/);
    assert.match(body, /acknowledge/);
    assert.match(body, /Delete My Account/);
  }
});

test('contact import and reset disclosures remain consistent across the authoritative legal texts', async () => {
  const privacy = await readFile('FinSync_Ji_Privacy_Policy.txt', 'utf8');
  const terms = await readFile('FinSync_Ji_Terms_of_Service.txt', 'utf8');
  for (const body of [privacy, terms]) {
    assert.match(body, /Revision date: 4 December 2026/);
    assert.match(body, /contact import/i);
    assert.match(body, /On Android, Reset to Zero (?:is an intentional native Clear App Data operation|clears .* after two confirmations and App Lock verification if enabled)/);
    assert.match(body, /unsynchronized changes/i);
    assert.match(body, /Google Drive backups and externally exported files/);
    assert.match(body, /shared.*group/i);
    assert.match(body, /backup/i);
  }
  assert.match(privacy, /phone-specific Android Contacts picker/);
  assert.doesNotMatch(privacy, /READ_CONTACTS/);
  assert.match(terms, /custom multi-contact directory/);
  assert.match(terms, /Do not harvest contacts/);
  assert.match(await readFile('web/pages/PrivacyPage.tsx', 'utf8'), /FinSync_Ji_Privacy_Policy\.txt\?raw/);
  assert.match(await readFile('web/pages/TermsPage.tsx', 'utf8'), /FinSync_Ji_Terms_of_Service\.txt\?raw/);
});
