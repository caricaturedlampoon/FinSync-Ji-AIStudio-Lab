import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => storageMap.get(k) ?? null,
  setItem: (k: string, v: string) => {
    storageMap.set(k, String(v));
  },
  removeItem: (k: string) => {
    storageMap.delete(k);
  },
  clear: () => {
    storageMap.clear();
  },
};

(globalThis as any).localStorage = mockLocalStorage;
(globalThis as any).window = {
  localStorage: mockLocalStorage,
};

describe('biometricAuthService — native availability & fail-closed outcomes', () => {
  afterEach(() => {
    storageMap.clear();
    mock.restoreAll();
  });

  it('reports unsupported/not-enrolled when native FinSyncBiometric reports unavailable, and handles cancel vs lockout', async () => {
    let availabilityPayload: any = {
      available: false,
      enrolled: false,
      biometricEnrolled: false,
      deviceCredentialAvailable: false,
      reason: 'No fingerprint or screen lock enrolled on device.',
    };
    let authPayload: any = { success: false, cancelled: true, error: 'Authentication cancelled' };

    mock.module('@capacitor/core', {
      namedExports: {
        Capacitor: {
          isNativePlatform: () => true,
          getPlatform: () => 'android',
          isPluginAvailable: (name: string) => name === 'FinSyncBiometric',
        },
        registerPlugin: () => ({
          isAvailable: async () => availabilityPayload,
          authenticate: async () => authPayload,
        }),
      },
    });

    const svc = await import('./biometricAuthService');
    svc.resetBiometricStatusCacheForTests();

    // Before first probe, must not blindly claim enrolled=true without a stored credential
    const initial = svc.getBiometricStatus();
    assert.equal(initial.enrolled, false);

    // Probe native unavailable device
    const unavailableStatus = await svc.getBiometricStatusAsync();
    assert.equal(unavailableStatus.supported, false);
    assert.equal(unavailableStatus.enrolled, false);
    assert.match(unavailableStatus.reason || '', /No fingerprint/i);

    const authWhenUnavailable = await svc.authenticateDeviceBiometrics();
    assert.equal(authWhenUnavailable.success, false);
    assert.equal(authWhenUnavailable.unavailable, true);

    // Probe native available + enrolled device, then test cancellation (never unlocks)
    availabilityPayload = {
      available: true,
      enrolled: true,
      biometricEnrolled: true,
      deviceCredentialAvailable: true,
    };
    const availableStatus = await svc.getBiometricStatusAsync();
    assert.equal(availableStatus.supported, true);
    assert.equal(availableStatus.enrolled, true);

    authPayload = { success: false, cancelled: true, error: 'Cancel' };
    const cancelledRes = await svc.authenticateDeviceBiometrics();
    assert.equal(cancelledRes.success, false);
    assert.equal(cancelledRes.cancelled, true);

    // Test lockout error propagation
    authPayload = { success: false, lockedOut: true, error: 'Too many attempts' };
    const lockedRes = await svc.authenticateDeviceBiometrics();
    assert.equal(lockedRes.success, false);
    assert.equal(lockedRes.lockedOut, true);
    assert.equal(lockedRes.error, 'Too many attempts');

    // Test enrollment success persists marker cleanly
    authPayload = { success: true };
    const enrolledRes = await svc.enrollDeviceBiometrics();
    assert.equal(enrolledRes.success, true);
    assert.equal(storageMap.get('finsync_bio_credential_id'), 'native_android_biometric');
  });
});
