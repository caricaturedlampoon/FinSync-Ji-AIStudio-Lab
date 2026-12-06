import { Capacitor, registerPlugin } from '@capacitor/core';

export interface NativeBiometricAvailability {
  available: boolean;
  enrolled?: boolean;
  biometricEnrolled?: boolean;
  deviceCredentialAvailable?: boolean;
  statusCode?: number;
  reason?: string;
}

export interface NativeBiometricAuthResponse {
  success: boolean;
  cancelled?: boolean;
  lockedOut?: boolean;
  unavailable?: boolean;
  errorCode?: number;
  error?: string;
}

interface FinSyncBiometricPlugin {
  isAvailable(): Promise<NativeBiometricAvailability>;
  authenticate(options?: { title?: string; subtitle?: string }): Promise<NativeBiometricAuthResponse>;
}

const FinSyncBiometric = registerPlugin<FinSyncBiometricPlugin>('FinSyncBiometric');

export interface BiometricStatus {
  supported: boolean;
  enrolled: boolean;
  biometricEnrolled?: boolean;
  deviceCredentialAvailable?: boolean;
  reason?: string;
  enrolledAt?: string | null;
}

const CREDENTIAL_STORAGE_KEY = 'finsync_bio_credential_id';
const ENROLLED_AT_STORAGE_KEY = 'finsync_bio_enrolled_at';

let lastNativeAvailability: NativeBiometricAvailability | null = null;

/**
 * Reset cached native biometric state (primarily used in unit tests)
 */
export function resetBiometricStatusCacheForTests(): void {
  lastNativeAvailability = null;
}

/**
 * Check if the current device/browser supports hardware platform biometrics
 */
export async function isPlatformBiometricsAvailable(): Promise<boolean> {
  if (typeof window === 'undefined') return false;

  // On native Android / Capacitor platform, query the native FinSyncBiometric plugin
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await FinSyncBiometric.isAvailable();
      lastNativeAvailability = res ?? { available: false, enrolled: false };
      return Boolean(res?.available);
    } catch (e) {
      console.warn('[Biometrics:Native] isAvailable error:', e);
      lastNativeAvailability = { available: false, enrolled: false };
      return false;
    }
  }

  // Pure Web / PWA fallback via WebAuthn platform authenticator
  if (!window.PublicKeyCredential) return false;
  if (typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') {
    return false;
  }
  try {
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch (e) {
    console.warn('[Biometrics:WebAuthn] Error checking platform authenticator:', e);
    return false;
  }
}

/**
 * Synchronous biometric status snapshot (uses last verified native check on Android rather than assuming enrolled=true).
 */
export function getBiometricStatus(): BiometricStatus {
  if (typeof window === 'undefined') {
    return { supported: false, enrolled: false };
  }
  const enrolledAt = localStorage.getItem(ENROLLED_AT_STORAGE_KEY);
  const hasStoredKey = Boolean(localStorage.getItem(CREDENTIAL_STORAGE_KEY));

  if (Capacitor.isNativePlatform()) {
    if (lastNativeAvailability !== null) {
      const available = Boolean(lastNativeAvailability.available);
      const osEnrolled = Boolean(
        available &&
          (lastNativeAvailability.biometricEnrolled ??
            lastNativeAvailability.enrolled ??
            lastNativeAvailability.deviceCredentialAvailable ??
            true),
      );
      return {
        supported: available,
        enrolled: osEnrolled,
        biometricEnrolled: lastNativeAvailability.biometricEnrolled,
        deviceCredentialAvailable: lastNativeAvailability.deviceCredentialAvailable,
        reason: lastNativeAvailability.reason,
        enrolledAt: osEnrolled ? enrolledAt : null,
      };
    }
    return {
      supported: Capacitor.isPluginAvailable('FinSyncBiometric'),
      enrolled: hasStoredKey,
      enrolledAt: hasStoredKey ? enrolledAt : null,
    };
  }

  const supported = Boolean(window.PublicKeyCredential);
  return {
    supported,
    enrolled: hasStoredKey,
    enrolledAt,
  };
}

/**
 * Authoritative async biometric capability & enrollment probe.
 */
export async function getBiometricStatusAsync(): Promise<BiometricStatus> {
  if (typeof window === 'undefined') {
    return { supported: false, enrolled: false };
  }
  await isPlatformBiometricsAvailable();
  return getBiometricStatus();
}

/**
 * Convert an ArrayBuffer / Uint8Array to a Base64 string for safe storage
 */
function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Convert a Base64 string back to ArrayBuffer (BufferSource)
 */
function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return buffer;
}

/**
 * Enroll this device's biometric sensor (fingerprint, face, or hardware key).
 * Triggers the native Android / OS Biometric enrollment prompt.
 */
export async function enrollDeviceBiometrics(
  userName = 'FinSync Vault'
): Promise<{ success: boolean; cancelled?: boolean; unavailable?: boolean; error?: string }> {
  if (Capacitor.isNativePlatform()) {
    const available = await isPlatformBiometricsAvailable();
    if (!available) {
      return {
        success: false,
        unavailable: true,
        error:
          lastNativeAvailability?.reason ||
          'No biometric sensor or device screen lock is set up on this phone.',
      };
    }
    try {
      const res = await FinSyncBiometric.authenticate({
        title: 'FinSync Biometric Vault',
        subtitle: 'Authenticate using Fingerprint, Face, or Device PIN to enable Vault',
      });
      if (res && res.success) {
        localStorage.setItem(CREDENTIAL_STORAGE_KEY, 'native_android_biometric');
        localStorage.setItem(ENROLLED_AT_STORAGE_KEY, new Date().toISOString());
        return { success: true };
      }
      return {
        success: false,
        cancelled: Boolean(res?.cancelled),
        unavailable: Boolean(res?.unavailable),
        error:
          res?.error ||
          (res?.cancelled
            ? 'Biometric enrollment was cancelled.'
            : 'Biometric enrollment was not recognized.'),
      };
    } catch (e: any) {
      console.warn('[Biometrics:Native] enroll error:', e);
      return {
        success: false,
        error: e?.message || 'Failed to enroll native Android biometrics.',
      };
    }
  }

  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    return {
      success: false,
      error: 'Biometric authentication is not supported on this device/browser.',
    };
  }

  const isAvailable = await isPlatformBiometricsAvailable();
  if (!isAvailable) {
    return {
      success: false,
      error: 'No hardware biometric sensor detected or enabled on this device.',
    };
  }

  try {
    const challenge = new Uint8Array(32);
    window.crypto.getRandomValues(challenge);

    const userId = new Uint8Array(16);
    window.crypto.getRandomValues(userId);

    const publicKeyCredentialCreationOptions: PublicKeyCredentialCreationOptions = {
      challenge,
      rp: {
        name: 'FinSync Vault',
        id: window.location.hostname || undefined,
      },
      user: {
        id: userId,
        name: 'vault_owner',
        displayName: userName,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60000,
      attestation: 'none',
    };

    const credential = (await navigator.credentials.create({
      publicKey: publicKeyCredentialCreationOptions,
    })) as PublicKeyCredential | null;

    if (!credential || !credential.rawId) {
      return {
        success: false,
        error: 'Biometric registration was incomplete or returned no credential.',
      };
    }

    const base64Id = bufferToBase64(credential.rawId);
    localStorage.setItem(CREDENTIAL_STORAGE_KEY, base64Id);
    localStorage.setItem(ENROLLED_AT_STORAGE_KEY, new Date().toISOString());

    return { success: true };
  } catch (err: any) {
    console.warn('[Biometrics] Enrollment exception:', err);
    if (err.name === 'NotAllowedError') {
      return {
        success: false,
        error: 'Biometric registration was cancelled or timed out. Please try again.',
      };
    }
    return {
      success: false,
      error: err.message || 'Failed to register biometric credentials.',
    };
  }
}

/**
 * Authenticate using registered platform biometrics (fingerprint / face).
 * Strictly requires hardware verification success. Never returns true on cancel or error.
 */
export async function authenticateDeviceBiometrics(): Promise<{
  success: boolean;
  cancelled?: boolean;
  unavailable?: boolean;
  lockedOut?: boolean;
  error?: string;
}> {
  // On native Android / Capacitor platforms, invoke the native FinSyncBiometric plugin directly
  if (Capacitor.isNativePlatform()) {
    const available = await isPlatformBiometricsAvailable();
    if (!available) {
      return {
        success: false,
        unavailable: true,
        error:
          lastNativeAvailability?.reason ||
          'Device biometrics are unavailable. Please enter your FinSync PIN.',
      };
    }
    try {
      const res = await FinSyncBiometric.authenticate({
        title: 'FinSync Biometric Vault',
        subtitle: 'Authenticate using Fingerprint, Face, or Device PIN to continue',
      });
      if (res && res.success) {
        return { success: true };
      }
      return {
        success: false,
        cancelled: Boolean(res?.cancelled),
        unavailable: Boolean(res?.unavailable),
        lockedOut: Boolean(res?.lockedOut),
        error:
          res?.error ||
          (res?.cancelled
            ? 'Biometric verification was cancelled. Please enter your PIN.'
            : 'Biometric verification was not completed.'),
      };
    } catch (err: any) {
      console.warn('[Biometrics:Native] Authentication exception:', err);
      return {
        success: false,
        error: err?.message || 'Biometric verification failed. Please enter your PIN.',
      };
    }
  }

  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    return {
      success: false,
      error: 'Biometric authentication is not supported in this environment.',
    };
  }

  const isAvailable = await isPlatformBiometricsAvailable();
  if (!isAvailable) {
    return {
      success: false,
      error: 'No biometric hardware sensor detected on this device. Please use your PIN.',
    };
  }

  const savedCredBase64 = localStorage.getItem(CREDENTIAL_STORAGE_KEY);

  // If not yet enrolled on this device, run enrollment now:
  if (!savedCredBase64) {
    const enrollResult = await enrollDeviceBiometrics();
    return enrollResult;
  }

  try {
    const challenge = new Uint8Array(32);
    window.crypto.getRandomValues(challenge);

    const credIdBuffer = base64ToArrayBuffer(savedCredBase64);

    const publicKeyCredentialRequestOptions: PublicKeyCredentialRequestOptions = {
      challenge,
      allowCredentials: [
        {
          type: 'public-key',
          id: credIdBuffer,
          transports: ['internal'],
        },
      ],
      userVerification: 'required',
      timeout: 60000,
    };

    const assertion = (await navigator.credentials.get({
      publicKey: publicKeyCredentialRequestOptions,
    })) as PublicKeyCredential | null;

    if (assertion && assertion.id) {
      return { success: true };
    }

    return {
      success: false,
      error: 'Biometric verification failed. Please enter your PIN.',
    };
  } catch (err: any) {
    console.warn('[Biometrics] Authentication error:', err);
    if (err.name === 'NotAllowedError') {
      return {
        success: false,
        error: 'Biometric verification was cancelled. Please enter your PIN.',
      };
    }
    // If the device fingerprint changed or credential was revoked:
    if (err.name === 'InvalidStateError' || err.message?.includes('not allowed')) {
      localStorage.removeItem(CREDENTIAL_STORAGE_KEY);
      return {
        success: false,
        error: 'Biometrics need to be re-registered. Please unlock using your PIN.',
      };
    }
    return {
      success: false,
      error: err.message || 'Biometric authentication failed. Please use your PIN.',
    };
  }
}

/**
 * Clear stored biometric enrollment from localStorage
 */
export function clearDeviceBiometrics(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(CREDENTIAL_STORAGE_KEY);
  localStorage.removeItem(ENROLLED_AT_STORAGE_KEY);
}
