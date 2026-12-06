import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  captureNativeInvitationUrls,
  createInvitationInbox,
  extractJoinCredential,
  extractTokenFromURL,
  formatInvitationShareMessage,
  formatJoiningCode,
  generateJoiningCode,
  generateInvitationURL,
  generateSecretInviteToken,
  INVITATION_ORIGIN,
  normalizeJoiningCode,
  tokenFromInvitationLink,
  WEB_INVITATION_ORIGIN,
} from './invitationLinks';

const first = 'A'.repeat(28);
const second = 'B'.repeat(28);
const link = (token: string) => `${INVITATION_ORIGIN}/join?token=${token}`;

test('cold-start invitation remains available to a later subscriber without a second delivery', async () => {
  const inbox = createInvitationInbox();
  let emit!: (event: { url: string }) => void;
  await captureNativeInvitationUrls({
    async addListener(event, listener) { assert.equal(event, 'appUrlOpen'); emit = listener; },
    async getLaunchUrl() { return { url: link(first) }; },
  }, inbox);
  const seen = [inbox.getSnapshot()];
  const unsubscribe = inbox.subscribe(() => seen.push(inbox.getSnapshot()));
  emit({ url: link(first) });
  unsubscribe();
  assert.deepEqual(seen, [first]);
  assert.equal(inbox.getSnapshot(), first);
});

test('a running-app invitation takes precedence over a late launch URL', async () => {
  const inbox = createInvitationInbox();
  let emit!: (event: { url: string }) => void;
  await captureNativeInvitationUrls({
    async addListener(_, listener) { emit = listener; },
    async getLaunchUrl() {
      emit({ url: link(second) });
      return { url: link(first) };
    },
  }, inbox);
  assert.equal(inbox.getSnapshot(), second);
  inbox.dismiss(second);
  assert.equal(inbox.getSnapshot(), null);
});

test('an OAuth URL received while starting does not suppress a valid launch invitation', async () => {
  const inbox = createInvitationInbox();
  await captureNativeInvitationUrls({
    async addListener(_, listener) {
      listener({ url: `${INVITATION_ORIGIN}/__/auth/handler?token=${second}` });
    },
    async getLaunchUrl() { return { url: link(first) }; },
  }, inbox);
  assert.equal(inbox.getSnapshot(), first);
});

test('preserves the active invitation while sign-in is in progress and offers the next link after dismissal', () => {
  const inbox = createInvitationInbox();
  const seen: (string | null)[] = [];
  inbox.subscribe(() => seen.push(inbox.getSnapshot()));
  inbox.receive(link(first));
  inbox.receive(link(second));
  inbox.receive(link(second));
  inbox.dismiss(second);
  assert.equal(inbox.getSnapshot(), first);
  inbox.dismiss(first);
  assert.deepEqual(seen, [first, second]);
});

test('ignores a trailing duplicate and lets recipients return to the same link after approval', () => {
  let now = 1000;
  const inbox = createInvitationInbox(() => now);
  inbox.receive(link(first));
  inbox.dismiss(first);
  inbox.receive(link(first));
  assert.equal(inbox.getSnapshot(), null);
  now += 5000;
  inbox.receive(link(first));
  assert.equal(inbox.getSnapshot(), first);
});

test('rejects unrelated URLs, ambiguous or malformed tokens, and keeps paste and web routing', () => {
  const inbox = createInvitationInbox();
  for (const url of [first, `https://example.com/join?token=${first}`,
    `com.finsync.app://join?token=${first}`, `${link(first)}&token=${second}`,
    `${INVITATION_ORIGIN}/join?token=short`, `${INVITATION_ORIGIN}/join?token=${first}%2F`]) {
    assert.equal(inbox.receive(url), false);
  }
  assert.equal(extractTokenFromURL(link(first)), first);
  assert.equal(tokenFromInvitationLink(`${WEB_INVITATION_ORIGIN}/split/join?token=${first}`), first);
  assert.equal(tokenFromInvitationLink(`${WEB_INVITATION_ORIGIN}/split/join/?token=${second}`), second);
  assert.equal(tokenFromInvitationLink(`${WEB_INVITATION_ORIGIN}/other?token=${first}`), null);
  assert.equal(extractTokenFromURL(` ${first} `), first);
  assert.equal(inbox.receive(`http://localhost:3000/join?token=${second}`, 'http://localhost:3000'), true);
  assert.equal(inbox.getSnapshot(), second);
});

test('a restored Android inbox resumes after the WebView is recreated and clears only on dismissal', async () => {
  let persisted: { revision: number; token?: string } = { revision: 2, token: first };
  let queued: string | undefined = second;
  const native = {
    async addListener() {},
    async getPending() { return persisted; },
    async dismiss({ token }: { token: string }) {
      assert.equal(token, persisted.token);
      persisted = { revision: persisted.revision + 1, token: queued };
      queued = undefined;
      return persisted;
    },
  };

  const beforeInterruption = createInvitationInbox();
  await beforeInterruption.connectNative(native);
  assert.equal(beforeInterruption.getSnapshot(), first);

  const resumed = createInvitationInbox();
  await resumed.connectNative(native);
  assert.equal(resumed.getSnapshot(), first);
  resumed.dismiss(first);
  await Promise.resolve();
  assert.equal(resumed.getSnapshot(), second);
  resumed.dismiss(second);
  await Promise.resolve();

  const afterDismissal = createInvitationInbox();
  await afterDismissal.connectNative(native);
  assert.equal(afterDismissal.getSnapshot(), null);
});

test('a newer Android intent wins over older snapshots and can reroute the same pending token', async () => {
  const inbox = createInvitationInbox();
  let publish!: (snapshot: { revision: number; token?: string }) => void;
  await inbox.connectNative({
    async addListener(_, listener) { publish = listener; },
    async getPending() {
      publish({ revision: 2, token: second });
      return { revision: 1, token: first };
    },
    async dismiss() { return { revision: 4 }; },
  });
  assert.equal(inbox.getSnapshot(), second);
  const routing = inbox.getRoutingSnapshot();
  publish({ revision: 3, token: second });
  assert.equal(inbox.getRoutingSnapshot(), routing + 1);
  assert.equal(inbox.getSnapshot(), second);
  inbox.dismiss(second);
  await Promise.resolve();
  publish({ revision: 3, token: second });
  assert.equal(inbox.getSnapshot(), null);
});

test('generates, formats, normalizes, and parses both constant Secret Links and Joining Codes', () => {
  const token = generateSecretInviteToken();
  assert.match(token, /^[A-Za-z0-9]{28}$/);
  assert.deepEqual(extractJoinCredential(link(token)), { kind: 'link', key: token });
  assert.deepEqual(extractJoinCredential(`  ${token}  `), { kind: 'link', key: token });

  const code = generateJoiningCode();
  assert.match(code, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
  const formatted = formatJoiningCode(code);
  assert.match(formatted, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(normalizeJoiningCode(` ${formatted.toLowerCase()} `), code);
  assert.deepEqual(extractJoinCredential(` ${formatted.toLowerCase()} `), { kind: 'code', key: code });
  assert.equal(extractJoinCredential(''), null);
  assert.equal(extractJoinCredential('abc'), null);
});

test('matches the declared invitation paths on both hosts and always generates the stable canonical URL', () => {
  for (const origin of [INVITATION_ORIGIN, WEB_INVITATION_ORIGIN]) {
    for (const path of ['/join', '/join/', '/split/join', '/split/join/']) {
      const url = `${origin}${path}?token=${first}`;
      assert.equal(extractTokenFromURL(url), first);
      assert.equal(tokenFromInvitationLink(url, origin), first);
      assert.equal(generateInvitationURL(extractTokenFromURL(url)!), link(first));
    }
    assert.equal(tokenFromInvitationLink(`${origin}/__/auth/handler?token=${first}`, origin), null);
  }
  assert.equal(tokenFromInvitationLink(`https://example.invalid/split/join?token=${first}`), null);
});

test('formats the same short link-only message for every share target', () => {
  assert.equal(formatInvitationShareMessage('Goa trip', link(first), 'TRIP1234'),
    `Hey! 👋 Join our *Goa trip* group on *FinSync Ji* to split expenses easily! 💸\n\n🔗 Join here: ${link(first)}\n\n🔑 Group Code: TRIP1234`);
});
