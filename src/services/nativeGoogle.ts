import { Capacitor, registerPlugin } from '@capacitor/core';
import { getRuntimeFirebaseEnvironment } from './firebase/firebaseEnvironment';

export const isNativeAndroid = () => Capacitor.getPlatform() === 'android';

const plugin = registerPlugin<{
  signIn(options: { webClientId: string }): Promise<{ idToken: string }>;
  authorizeDrive(options: {
    email: string;
    interactive: boolean;
    expiredAccessToken?: string;
  }): Promise<{ accessToken?: string }>;
  clearCredentialState(): Promise<void>;
}>('FinSyncGoogle');

export async function nativeGoogleIdToken(): Promise<string> {
  const env = getRuntimeFirebaseEnvironment();
  const webClientId = env.config?.oAuthClientId?.trim();
  if (!env.verified || !webClientId) {
    throw new Error('Google Sign-In OAuth client is not configured for this build.');
  }
  const { idToken } = await plugin.signIn({ webClientId });
  return idToken;
}

export const authorizeNativeDrive = (email: string, interactive: boolean, expiredAccessToken?: string) =>
  plugin.authorizeDrive({ email, interactive, expiredAccessToken });

export const clearNativeGoogleCredential = () => isNativeAndroid() ? plugin.clearCredentialState() : Promise.resolve();
