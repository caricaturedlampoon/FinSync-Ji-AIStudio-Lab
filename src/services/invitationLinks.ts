import { validInvitationToken } from './firebase/sharedInvitationClaim';
import { CANONICAL_INVITATION_ORIGIN, CANONICAL_INVITATION_URL, EXPECTED_PRODUCTION_WEBSITE } from './firebase/firebaseEnvironment';

export const INVITATION_ORIGIN = CANONICAL_INVITATION_ORIGIN;
export const WEB_INVITATION_ORIGIN = EXPECTED_PRODUCTION_WEBSITE;
const invitationPaths = new Set(['/join', '/join/', '/split/join', '/split/join/']);
const DUPLICATE_WINDOW_MS = 5000;

export function tokenFromInvitationLink(value: string, origin?: string): string | null {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    const knownHost = url.origin === INVITATION_ORIGIN || url.origin === WEB_INVITATION_ORIGIN;
    const sameWebOrigin = origin === url.origin && (url.protocol === 'https:' || url.protocol === 'http:');
    if ((!knownHost && !sameWebOrigin) || !invitationPaths.has(url.pathname)) return null;
    const [token, ...duplicates] = url.searchParams.getAll('token');
    return token && !duplicates.length && validInvitationToken(token) ? token : null;
  } catch {
    return null;
  }
}

export function generateInvitationURL(token: string): string {
  const url = new URL(CANONICAL_INVITATION_URL);
  url.searchParams.set('token', token);
  return url.href;
}

export function formatInvitationShareMessage(groupName: string, inviteUrl: string, accessCode?: string): string {
  const codeLine = accessCode ? `\n\n🔑 Group Code: ${accessCode}` : '';
  return `Hey! 👋 Join our *${groupName}* group on *FinSync Ji* to split expenses easily! 💸\n\n🔗 Join here: ${inviteUrl}${codeLine}`;
}

export function extractTokenFromURL(value: string): string | null {
  const input = value.trim();
  return validInvitationToken(input) ? input : tokenFromInvitationLink(input);
}

const JOIN_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateSecretInviteToken(length = 28): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return Array.from(array, (byte) => chars[byte % chars.length]).join('');
}

export function generateJoiningCode(length = 8): string {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return Array.from(array, (byte) => JOIN_CODE_ALPHABET[byte % JOIN_CODE_ALPHABET.length]).join('');
}

export function formatJoiningCode(code: string): string {
  const clean = code.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

export function normalizeJoiningCode(value: string): string | null {
  const cleaned = value.trim().toUpperCase().replace(/[\s-]+/g, '');
  return /^[A-Z0-9]{6,16}$/.test(cleaned) ? cleaned : null;
}

export type JoinCredential =
  | { kind: 'link'; key: string }
  | { kind: 'code'; key: string };

export function extractJoinCredential(value: string): JoinCredential | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const token = extractTokenFromURL(trimmed);
  if (token) return { kind: 'link', key: token };
  const code = normalizeJoiningCode(trimmed);
  if (code) return { kind: 'code', key: code };
  return null;
}

interface NativeInvitationSnapshot {
  revision: number;
  token?: string;
}

interface NativeInvitationInbox {
  addListener(event: 'changed', listener: (snapshot: NativeInvitationSnapshot) => void): Promise<unknown>;
  getPending(): Promise<NativeInvitationSnapshot>;
  dismiss(options: { token: string }): Promise<NativeInvitationSnapshot>;
}

export function createInvitationInbox(now: () => number = Date.now) {
  let active: string | null = null;
  let next: string | null = null;
  let lastClosed: { token: string; at: number } | null = null;
  const listeners = new Set<() => void>();
  let native: NativeInvitationInbox | undefined;
  let revision = -1;
  let routingRevision = 0;

  const notify = () => {
    routingRevision++;
    listeners.forEach(listener => listener());
  };
  const applyNativeSnapshot = (snapshot: NativeInvitationSnapshot) => {
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision <= revision ||
        (snapshot.token !== undefined && !validInvitationToken(snapshot.token))) return;
    revision = snapshot.revision;
    active = snapshot.token ?? null;
    notify();
  };

  return {
    async connectNative(source: NativeInvitationInbox) {
      native = source;
      // Subscribe before reading so an intent during WebView startup cannot be missed.
      await source.addListener('changed', applyNativeSnapshot).catch(() => undefined);
      applyNativeSnapshot(await source.getPending());
    },
    getSnapshot: () => active,
    getRoutingSnapshot: () => routingRevision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    receive(url: string, origin?: string): boolean {
      const token = tokenFromInvitationLink(url, origin);
      if (!token) return false;
      if (token === active || token === next ||
          (lastClosed?.token === token && now() - lastClosed.at < DUPLICATE_WINDOW_MS)) return true;
      if (active) {
        next = token;
      } else {
        active = token;
        notify();
      }
      return true;
    },
    dismiss(token: string) {
      if (active !== token) return;
      if (native) {
        void native.dismiss({ token }).then(applyNativeSnapshot).catch(() => undefined);
        return;
      }
      lastClosed = { token, at: now() };
      active = next;
      next = null;
      notify();
    },
  };
}

interface NativeInvitationUrls {
  addListener(event: 'appUrlOpen', listener: (event: { url: string }) => void): Promise<unknown>;
  getLaunchUrl(): Promise<{ url: string } | undefined>;
}

export async function captureNativeInvitationUrls(
  app: NativeInvitationUrls, inbox: ReturnType<typeof createInvitationInbox>,
): Promise<void> {
  let receivedLiveInvitation = false;
  try {
    await app.addListener('appUrlOpen', ({ url }) => {
      if (inbox.receive(url)) receivedLiveInvitation = true;
    });
  } catch {
    // A launch URL can still be available when listener registration fails.
  }
  try {
    const launch = await app.getLaunchUrl();
    // An invitation received after startup takes precedence over the initial intent.
    if (!receivedLiveInvitation && launch?.url) inbox.receive(launch.url);
  } catch {
    // The running listener can still accept future links.
  }
}

export const invitationInbox = createInvitationInbox();
