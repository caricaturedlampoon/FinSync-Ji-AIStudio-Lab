import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';
import {
  clearRegisteredProfileCache,
  getRegistrationBlockReason,
  isRegisteredIdentityComplete,
  loadRegisteredProfileCache,
  resolveDuplicateMobileAmbiguity,
  saveRegisteredProfileCache,
  validateRegistrationInput,
} from './userRegistration';

describe('userRegistration — UID-scoped profile registration & duplicate mobile disambiguation', () => {
  beforeEach(() => {
    clearRegisteredProfileCache();
  });

  it('requires UID, name, verified Google email, and 10-digit Indian mobile without OTP or country-code input', () => {
    assert.equal(
      validateRegistrationInput({
        uid: 'u_1',
        name: 'Aarav',
        email: 'aarav@gmail.com',
        emailVerified: true,
        mobile: '+919876543210',
      }).valid,
      false,
    );

    assert.equal(
      validateRegistrationInput({
        uid: 'u_1',
        name: 'Aarav',
        email: 'aarav@gmail.com',
        emailVerified: false,
        mobile: '9876543210',
      }).valid,
      false,
    );

    const ok = validateRegistrationInput({
      uid: 'u_1',
      name: '  Aarav Mehta  ',
      email: 'AARAV@GMAIL.COM',
      emailVerified: true,
      mobile: '9876543210',
    });
    assert.equal(ok.valid, true);
    assert.deepEqual(ok.normalized, {
      uid: 'u_1',
      name: 'Aarav Mehta',
      email: 'aarav@gmail.com',
      mobile: '9876543210',
    });
  });

  it('persists one registered profile per UID in isolated cache and gates incomplete accounts', () => {
    assert.ok(
      getRegistrationBlockReason({
        uid: 'u_one',
        name: 'Priya',
        email: 'priya@gmail.com',
        emailVerified: true,
      }),
    );

    saveRegisteredProfileCache({
      uid: 'u_one',
      name: 'Priya Sharma',
      email: 'priya@gmail.com',
      mobile: '9811122233',
      emailVerified: true,
      registrationCompleted: true,
      registeredAt: '2026-11-27T00:00:00.000Z',
    });

    assert.equal(
      isRegisteredIdentityComplete({
        uid: 'u_one',
        email: 'priya@gmail.com',
        emailVerified: true,
        name: 'Priya Sharma',
      }),
      true,
    );
    assert.equal(
      getRegistrationBlockReason({
        uid: 'u_one',
        email: 'priya@gmail.com',
        emailVerified: true,
      }),
      null,
    );

    // Different UID must not inherit u_one's cached mobile
    assert.equal(loadRegisteredProfileCache('u_two'), null);
    assert.equal(
      isRegisteredIdentityComplete({
        uid: 'u_two',
        email: 'other@gmail.com',
        emailVerified: true,
        name: 'Other User',
      }),
      false,
    );
  });

  it('permits duplicate mobile numbers and resolves ambiguity using verified email', () => {
    const candidates = [
      { uid: 'u_1', name: 'Rohan A', email: 'rohan.work@gmail.com', mobile: '9876543210' },
      { uid: 'u_2', name: 'Rohan B', email: 'rohan.personal@gmail.com', mobile: '9876543210' },
    ];

    const ambiguous = resolveDuplicateMobileAmbiguity(candidates);
    assert.equal(ambiguous.status, 'ambiguous');

    const byEmail = resolveDuplicateMobileAmbiguity(candidates, 'ROHAN.PERSONAL@GMAIL.COM');
    assert.equal(byEmail.status, 'resolved');
    if (byEmail.status === 'resolved') {
      assert.equal(byEmail.match.uid, 'u_2');
      assert.equal(byEmail.reason, 'verified_email');
    }

    const byUid = resolveDuplicateMobileAmbiguity(candidates, undefined, 'u_1');
    assert.equal(byUid.status, 'resolved');
    if (byUid.status === 'resolved') {
      assert.equal(byUid.match.uid, 'u_1');
      assert.equal(byUid.reason, 'uid');
    }
  });
});
