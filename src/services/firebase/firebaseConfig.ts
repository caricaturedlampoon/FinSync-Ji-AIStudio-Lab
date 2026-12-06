/**
 * Single Firebase entry point for Group Expenses and the existing Google Drive auth flow.
 * Cloud access is disabled unless the build selected a verified environment explicitly.
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  type Firestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import { connectAuthEmulator, getAuth, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator } from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import {
  getRuntimeFirebaseEnvironment, firebaseEnvironmentDiagnostic,
  type FirebaseEnvironment,
} from './firebaseEnvironment';

let _app: FirebaseApp | null = null;
let _auth: Auth | null = null;
let _firestore: Firestore | null = null;
let _storage: FirebaseStorage | null = null;
let _authEmulatorConnected = false;
let _firestoreEmulatorConnected = false;

export function matchesFirebaseAppIdentity(
  app: Pick<FirebaseApp, 'options'>,
  environment: FirebaseEnvironment,
): boolean {
  if (!environment.verified || !environment.config) return false;
  return app.options.projectId === environment.projectId &&
    app.options.appId === environment.appId &&
    app.options.apiKey === environment.config.apiKey &&
    app.options.authDomain === environment.config.authDomain;
}

export function initFirebase(): FirebaseApp | null {
  const environment = getRuntimeFirebaseEnvironment();
  if (!environment.verified || !environment.config) return null;
  if (_app) return matchesFirebaseAppIdentity(_app, environment) ? _app : null;

  try {
    const existing = getApps().find((candidate) => candidate.name === '[DEFAULT]');
    if (existing && !matchesFirebaseAppIdentity(existing, environment)) {
      console.error('[FinSync:Firebase] Existing default app has a different Firebase identity; cloud access blocked.');
      return null;
    }
    const app = existing ?? initializeApp(environment.config);
    if (!matchesFirebaseAppIdentity(app, environment)) return null;
    _app = app;
    return app;
  } catch (err) {
    console.warn('[FinSync:Firebase] Initialization blocked:', err);
    return null;
  }
}

export function getFirebaseAuth(): Auth | null {
  const app = initFirebase();
  if (!app) return null;
  const environment = getRuntimeFirebaseEnvironment();
  if (!environment.verified || !environment.emulator) return null;
  if (_auth) return _auth;
  try {
    const auth = getAuth(app);
    if (!_authEmulatorConnected) {
      connectAuthEmulator(auth, `http://${environment.emulator.authHost}:${environment.emulator.authPort}`, { disableWarnings: true });
      _authEmulatorConnected = true;
    }
    _auth = auth;
    return _auth;
  } catch (err) {
    console.warn('[FinSync:Firebase] Auth initialization failed:', err);
    return null;
  }
}

export function getFirestoreDB(): Firestore | null {
  const environment = getRuntimeFirebaseEnvironment();
  const app = initFirebase();
  if (!app || !environment.databaseId || !environment.emulator) return null;
  if (_firestore) return _firestore;
  try {
    const firestore = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      experimentalAutoDetectLongPolling: true,
    }, environment.databaseId);
    connectFirestoreEmulator(firestore, environment.emulator.firestoreHost, environment.emulator.firestorePort);
    _firestoreEmulatorConnected = true;
    _firestore = firestore;
    console.info('[FinSync:Firebase]', firebaseEnvironmentDiagnostic(environment));
    return _firestore;
  } catch (persistentErr: any) {
    try {
      const firestore = initializeFirestore(app, {
        localCache: memoryLocalCache(),
        experimentalAutoDetectLongPolling: true,
      }, environment.databaseId);
      connectFirestoreEmulator(firestore, environment.emulator.firestoreHost, environment.emulator.firestorePort);
      _firestoreEmulatorConnected = true;
      _firestore = firestore;
      console.info('[FinSync:Firebase]', firebaseEnvironmentDiagnostic(environment));
      return _firestore;
    } catch (err: any) {
      console.error('[FinSync:Firebase] initializeFirestore failed:', err?.code || err?.message || persistentErr || err);
      return null;
    }
  }
}

export function getInitializedFirestoreDB(): Firestore | null {
  return _firestore;
}

export function getFirebaseStorage(): FirebaseStorage | null {
  const app = initFirebase();
  if (!app) return null;
  if (_storage) return _storage;
  try {
    _storage = getStorage(app);
    return _storage;
  } catch (err) {
    console.warn('[FinSync:Firebase] Storage initialization failed:', err);
    return null;
  }
}

export function isFirebaseAvailable(): boolean {
  return initFirebase() !== null && (_authEmulatorConnected || _firestoreEmulatorConnected);
}
