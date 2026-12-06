import type { User } from 'firebase/auth';
import { getFirebaseAuth } from './firebase/firebaseConfig';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

let authorization: { user: User; email: string; token: string } | undefined;
let generation = 0;

export function getDriveAuthorizationGeneration(): number {
  return generation;
}

export function clearDriveAccessToken(): void {
  generation++;
  authorization = undefined;
}

export function getDriveAccessToken(user = getFirebaseAuth()?.currentUser): string {
  return user && authorization?.user === user && authorization.email === user.email
    ? authorization.token
    : '';
}

export function bindDriveAccessToken(user: User, token: string, expectedGeneration: number): string {
  if (expectedGeneration !== generation || user !== getFirebaseAuth()?.currentUser || !user.email || !token) {
    return '';
  }
  authorization = { user, email: user.email, token };
  return token;
}
