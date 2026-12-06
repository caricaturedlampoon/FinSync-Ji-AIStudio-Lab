import type { FirebaseOptions } from 'firebase/app';
import productionConfig from '../../../firebase-applet-config.json';

type AppletFirebaseConfig = FirebaseOptions & {
  firestoreDatabaseId?: string;
  oAuthClientId?: string;
};

const appletConfig = productionConfig as AppletFirebaseConfig;

export const EXPECTED_PRODUCTION_PROJECT_ID = 'finsync-d4d73';
export const EXPECTED_PRODUCTION_DATABASE_ID = '(default)';
export const EXPECTED_PRODUCTION_HOSTING_SITE = 'finsyncji';
export const EXPECTED_PRODUCTION_WEBSITE = 'https://finsyncji.web.app';
export const CANONICAL_INVITATION_HOSTING_SITE = EXPECTED_PRODUCTION_PROJECT_ID;
export const CANONICAL_INVITATION_ORIGIN = `https://${CANONICAL_INVITATION_HOSTING_SITE}.firebaseapp.com`;
export const CANONICAL_INVITATION_URL = `${CANONICAL_INVITATION_ORIGIN}/join`;
export const WEB_INVITATION_JOIN_ROUTE = `${EXPECTED_PRODUCTION_WEBSITE}/split/join`;
export const PRODUCTION_ANDROID_APP_ID = 'com.finsync.app';
export const EXPECTED_PRODUCTION_SENDER_ID = '134746432717';
export const EXPECTED_PRODUCTION_OAUTH_CLIENT_ID =
  '134746432717-s63dl0001oqf9ar4u3ip614j8iukdkd4.apps.googleusercontent.com';

export const FIRESTORE_DATABASE_ID = appletConfig.firestoreDatabaseId || EXPECTED_PRODUCTION_DATABASE_ID;
export const PRODUCTION_PROJECT_ID = appletConfig.projectId || EXPECTED_PRODUCTION_PROJECT_ID;
export const PRODUCTION_APP_ID = appletConfig.appId || '';
export const PRODUCTION_OAUTH_CLIENT_ID = appletConfig.oAuthClientId || EXPECTED_PRODUCTION_OAUTH_CLIENT_ID;
const LEGACY_REPOSITORY_NAME = 'finsync_group_repository';

export type FirebaseEnvironmentName = 'production' | 'development' | 'offline';
export interface FirebaseEnvironment {
  name: FirebaseEnvironmentName;
  verified: boolean;
  projectId: string | null;
  databaseId: string | null;
  appId: string | null;
  config: AppletFirebaseConfig | null;
  reason: string | null;
}

const offline = (reason: string): FirebaseEnvironment => ({
  name: 'offline', verified: false, projectId: null, databaseId: null,
  appId: null, config: null, reason,
});

const PLACEHOLDER_FIREBASE_PROJECTS = new Set([
  ['remixed', 'project', 'id'].join('-'),
]);

const FORBIDDEN_FIREBASE_PROJECTS = new Set([
  ['infinite', 'biplane', 'rzbz0'].join('-'),
  ['reference', 'bricolage', 'r5v9p'].join('-'),
  ...PLACEHOLDER_FIREBASE_PROJECTS,
]);

function hasValidProductionConfig(candidate: AppletFirebaseConfig, strictReleaseMode = false): boolean {
  const projectId = candidate.projectId?.trim() || '';
  const appId = candidate.appId?.trim() || '';
  const apiKey = candidate.apiKey?.trim() || '';
  const authDomain = candidate.authDomain?.trim() || '';
  const databaseId = candidate.firestoreDatabaseId?.trim() || EXPECTED_PRODUCTION_DATABASE_ID;
  const senderId = candidate.messagingSenderId?.trim() || '';

  if (!projectId || PLACEHOLDER_FIREBASE_PROJECTS.has(projectId)) return false;
  if (strictReleaseMode && FORBIDDEN_FIREBASE_PROJECTS.has(projectId)) return false;
  if (!databaseId || !authDomain || !appId || !apiKey) return false;
  if (/placeholder|example/i.test(projectId) || /placeholder|example/i.test(appId) || /placeholder|example/i.test(apiKey)) {
    return false;
  }

  if (strictReleaseMode) {
    if (projectId !== EXPECTED_PRODUCTION_PROJECT_ID) return false;
    if (databaseId !== EXPECTED_PRODUCTION_DATABASE_ID) return false;
    if (authDomain !== `${EXPECTED_PRODUCTION_PROJECT_ID}.firebaseapp.com`) return false;
    if (senderId && senderId !== EXPECTED_PRODUCTION_SENDER_ID) return false;
    if (!appId.startsWith(`1:${EXPECTED_PRODUCTION_SENDER_ID}:`)) return false;
    return true;
  }

  if (authDomain !== `${projectId}.firebaseapp.com` && !authDomain.endsWith('.firebaseapp.com') && !authDomain.endsWith('.web.app')) {
    return false;
  }
  if (senderId && !appId.startsWith(`1:${senderId}:`)) {
    return false;
  }
  return true;
}

function resolveProductionCandidate(override?: Partial<AppletFirebaseConfig>): AppletFirebaseConfig {
  if (!override) return appletConfig;
  return {
    ...appletConfig,
    ...(override.projectId ? { projectId: override.projectId } : {}),
    ...(override.appId ? { appId: override.appId } : {}),
    ...(override.apiKey ? { apiKey: override.apiKey } : {}),
    ...(override.authDomain ? { authDomain: override.authDomain } : {}),
    ...(override.storageBucket ? { storageBucket: override.storageBucket } : {}),
    ...(override.messagingSenderId ? { messagingSenderId: override.messagingSenderId } : {}),
    ...(override.oAuthClientId ? { oAuthClientId: override.oAuthClientId } : {}),
    ...(override.firestoreDatabaseId ? { firestoreDatabaseId: override.firestoreDatabaseId } : {}),
  };
}

/** Enable cloud access for standard web builds and explicit production builds when configured Firebase credentials are valid. */
export function resolveFirebaseEnvironment(
  mode: string,
  developmentConfig?: FirebaseOptions,
  nativePlatform = false,
  productionOverride?: Partial<AppletFirebaseConfig>,
): FirebaseEnvironment {
  if (mode === 'finsync-production' || mode === 'production') {
    const candidate = resolveProductionCandidate(productionOverride);
    if (!hasValidProductionConfig(candidate, true)) {
      return offline(
        `Firebase credentials for "${candidate.projectId || EXPECTED_PRODUCTION_PROJECT_ID}" are missing, incomplete, or fail project verification.`,
      );
    }
    return {
      name: 'production',
      verified: true,
      projectId: candidate.projectId!.trim(),
      databaseId: candidate.firestoreDatabaseId?.trim() || EXPECTED_PRODUCTION_DATABASE_ID,
      appId: candidate.appId!.trim(),
      config: candidate,
      reason: null,
    };
  }

  if (mode === 'development') {
    const candidate = resolveProductionCandidate(productionOverride);
    if (!hasValidProductionConfig(candidate, false)) {
      return offline(
        `Firebase sandbox development credentials for "${candidate.projectId || 'unconfigured'}" are missing, incomplete, or invalid.`,
      );
    }
    return {
      name: 'development',
      verified: true,
      projectId: candidate.projectId!.trim(),
      databaseId: candidate.firestoreDatabaseId?.trim() || EXPECTED_PRODUCTION_DATABASE_ID,
      appId: candidate.appId!.trim(),
      config: candidate,
      reason: null,
    };
  }

  if (mode === 'finsync-development') {
    // The current Android package and configuration belong exclusively to FinSync Ji production.
    if (nativePlatform) return offline('Development Firebase requires a separate Android native configuration.');
    const projectId = developmentConfig?.projectId?.trim();
    const appId = developmentConfig?.appId?.trim();
    if (!projectId || !appId || !developmentConfig?.apiKey || !developmentConfig.authDomain ||
        projectId === EXPECTED_PRODUCTION_PROJECT_ID || (PRODUCTION_APP_ID && appId === PRODUCTION_APP_ID)) {
      return offline('Development Firebase identity is missing, incomplete, or matches production.');
    }
    // Legacy auth and direct-write queues still use unscoped LocalStorage keys.
    // Keep the project-specific local namespace, but do not activate cloud access yet.
    return {
      name: 'development', verified: false, projectId, appId,
      databaseId: FIRESTORE_DATABASE_ID, config: null,
      reason: 'Development cloud access awaits scoped auth and legacy queue isolation.',
    };
  }

  return offline(`Firebase cloud access is disabled for Vite mode "${mode}".`);
}

export function getRuntimeFirebaseEnvironment(): FirebaseEnvironment {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | boolean | undefined> }).env;
  const productionOverride: Partial<AppletFirebaseConfig> = {
    projectId: typeof env?.VITE_FINSYNC_PROD_PROJECT_ID === 'string' ? env.VITE_FINSYNC_PROD_PROJECT_ID.trim() : undefined,
    appId: typeof env?.VITE_FINSYNC_PROD_APP_ID === 'string' ? env.VITE_FINSYNC_PROD_APP_ID.trim() : undefined,
    apiKey: typeof env?.VITE_FINSYNC_PROD_API_KEY === 'string' ? env.VITE_FINSYNC_PROD_API_KEY.trim() : undefined,
    authDomain: typeof env?.VITE_FINSYNC_PROD_AUTH_DOMAIN === 'string' ? env.VITE_FINSYNC_PROD_AUTH_DOMAIN.trim() : undefined,
    storageBucket: typeof env?.VITE_FINSYNC_PROD_STORAGE_BUCKET === 'string' ? env.VITE_FINSYNC_PROD_STORAGE_BUCKET.trim() : undefined,
    messagingSenderId: typeof env?.VITE_FINSYNC_PROD_MESSAGING_SENDER_ID === 'string'
      ? env.VITE_FINSYNC_PROD_MESSAGING_SENDER_ID.trim()
      : undefined,
    oAuthClientId: typeof env?.VITE_FINSYNC_PROD_OAUTH_CLIENT_ID === 'string' ? env.VITE_FINSYNC_PROD_OAUTH_CLIENT_ID.trim() : undefined,
  };
  const developmentConfig: FirebaseOptions = {
    projectId: String(env?.VITE_FINSYNC_DEV_PROJECT_ID || ''),
    appId: String(env?.VITE_FINSYNC_DEV_APP_ID || ''),
    apiKey: String(env?.VITE_FINSYNC_DEV_API_KEY || ''),
    authDomain: String(env?.VITE_FINSYNC_DEV_AUTH_DOMAIN || ''),
    storageBucket: String(env?.VITE_FINSYNC_DEV_STORAGE_BUCKET || ''),
    messagingSenderId: String(env?.VITE_FINSYNC_DEV_MESSAGING_SENDER_ID || ''),
  };
  const nativePlatform = typeof window !== 'undefined' &&
    Boolean((window as typeof window & { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor?.isNativePlatform?.());
  return resolveFirebaseEnvironment(String(env?.MODE || 'unconfigured'), developmentConfig, nativePlatform, productionOverride);
}

/** Production retains its original database; every other mode gets a separate namespace. */
export function getGroupRepositoryDatabaseName(environment: FirebaseEnvironment): string {
  if (environment.verified && environment.name === 'production') return LEGACY_REPOSITORY_NAME;
  if (!environment.projectId || !environment.databaseId || environment.name !== 'development') {
    return `${LEGACY_REPOSITORY_NAME}__offline`;
  }
  const scope = `${environment.name}_${environment.projectId}_${environment.databaseId}`
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${LEGACY_REPOSITORY_NAME}__${scope}`;
}

export function firebaseEnvironmentDiagnostic(environment = getRuntimeFirebaseEnvironment()): string {
  return `environment=${environment.name} project=${environment.projectId ?? 'none'} database=${environment.databaseId ?? 'none'} status=${environment.verified ? 'verified' : 'blocked'}`;
}
