import { GoogleAuthProvider, getRedirectResult, signInWithPopup, signInWithRedirect, type User } from 'firebase/auth';
import { getCurrentGroupUser, verifyGoogleSession } from '@src/services/firebase/authService';
import { getFirebaseAuth } from '@src/services/firebase/firebaseConfig';
import { trackUserSignIn } from '@src/services/firebase/userTracker';
import { withBrowserProfileWrite } from './browserAccountDeletionLock';

async function verifyAndTrack(user: User) {
  const auth = getFirebaseAuth();
  if (!await verifyGoogleSession(user) || auth?.currentUser !== user) {
    throw new Error('Google sign-in did not return a verified session.');
  }
  await withBrowserProfileWrite(user.uid, async () => {
    if (auth.currentUser !== user) throw new Error('The signed-in account changed.');
    await trackUserSignIn({
      uid: user.uid, email: user.email, displayName: user.displayName,
      photoURL: user.photoURL, emailVerified: user.emailVerified, provider: 'google.com', isAnonymous: false,
    });
  });
  if (auth.currentUser !== user) throw new Error('The signed-in account changed.');
  return getCurrentGroupUser()!;
}

let redirectResult: Promise<unknown> | undefined;
export function finishBrowserGoogleRedirect() {
  const auth = getFirebaseAuth();
  if (!auth) return Promise.resolve();
  return redirectResult ??= getRedirectResult(auth).then(result => result ? verifyAndTrack(result.user) : undefined);
}

const redirectFallbackCodes = new Set(['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment']);
let pendingSignIn: ReturnType<typeof verifyAndTrack> | undefined;

export function signInWithGoogle(options: { switchAccount?: boolean; joinCredential?: string } = {}) {
  return pendingSignIn ??= signInInBrowser(options).finally(() => { pendingSignIn = undefined; });
}

async function signInInBrowser({ switchAccount, joinCredential }: { switchAccount?: boolean; joinCredential?: string }) {
  const auth = getFirebaseAuth();
  if (!auth) throw new Error('Google sign-in requires a configured Firebase connection.');
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  if (switchAccount !== false) provider.setCustomParameters({ prompt: 'select_account' });

  let result;
  try {
    result = await signInWithPopup(auth, provider);
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw Object.assign(new Error('Google sign-in was cancelled.'), { isCancelled: true });
    }
    if (!code || !redirectFallbackCodes.has(code)) throw error;
    const previousUrl = window.location.href;
    if (joinCredential) {
      const url = new URL('/split/join', previousUrl);
      url.searchParams.set('token', joinCredential);
      window.history.replaceState(window.history.state, '', url);
    }
    try {
      await signInWithRedirect(auth, provider);
    } catch (redirectError) {
      if (joinCredential) window.history.replaceState(window.history.state, '', previousUrl);
      throw redirectError;
    }
    throw Object.assign(new Error('Redirecting to Google Sign-In…'), { isRedirecting: true });
  }
  return verifyAndTrack(result.user);
}
