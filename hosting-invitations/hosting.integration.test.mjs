import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';

const origin = 'http://127.0.0.1:5000';
const token = 'SyntheticHostingTestToken1234';

test('invitation routes serve the same private browser fallback directly', async () => {
  for (const path of ['/join', '/join/', '/split/join', '/split/join/']) {
    const response = await fetch(`${origin}${path}?token=${token}`, { redirect: 'manual' });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/);
    const html = await response.text();
    assert.match(html, /name="referrer" content="no-referrer"/);
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /Copy invitation link/);
    assert.match(html, /Join on Web/);
    assert.match(html, /Group Expenses → Join Group/);
    assert.match(html, /href="https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.finsync\.app" rel="noreferrer"/);
    assert.match(html, /tap the same invitation link/);
    assert.match(html, /Google Play starts the app without the invitation/);
    assert.ok(!html.includes(token));
  }

  const script = await fetch(origin + '/join.js', { redirect: 'manual' });
  assert.equal(script.status, 200);
  const source = await script.text();
  let copied;
  let click;
  const button = {
    hidden: true,
    addEventListener(event, listener) {
      assert.equal(event, 'click');
      click = listener;
    },
  };
  const status = {};
  const webLink = { href: 'https://finsyncji.web.app/split/join' };
  runInNewContext(source, {
    document: { getElementById: id => ({ 'copy-invitation': button, 'join-web': webLink,
      'copy-status': status })[id] },
    navigator: { clipboard: { async writeText(value) { copied = value; } } },
    window: { location: { search: `?token=${token}&unrelated=unused` } },
    URL, URLSearchParams,
  });
  assert.equal(button.hidden, false);
  assert.equal(webLink.href, `https://finsyncji.web.app/split/join?token=${token}`);
  await click();
  assert.equal(copied, `https://finsync-d4d73.firebaseapp.com/join?token=${token}`);
});

test('Digital Asset Links is served as JSON before any rewrite', async () => {
  const response = await fetch(origin + '/.well-known/assetlinks.json', { redirect: 'manual' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
  const statements = await response.json();
  const release = JSON.parse(readFileSync(new URL('./public/.well-known/assetlinks.json', import.meta.url), 'utf8'));
  const debug = JSON.parse(readFileSync(new URL('./assetlinks.debug.json', import.meta.url), 'utf8'));
  assert.deepEqual(statements, release);
  assert.equal(statements.length, 1);
  assert.equal(statements[0].target.sha256_cert_fingerprints.length, 1);
  assert.notDeepEqual(statements[0].target.sha256_cert_fingerprints, debug[0].target.sha256_cert_fingerprints);
  for (const statement of statements) {
    assert.deepEqual(statement.relation, ['delegate_permission/common.handle_all_urls']);
    assert.equal(statement.target.namespace, 'android_app');
    assert.equal(statement.target.package_name, 'com.finsync.app');
    assert.ok(statement.target.sha256_cert_fingerprints.length > 0);
    assert.ok(statement.target.sha256_cert_fingerprints.every(
      fingerprint => /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fingerprint),
    ));
  }
});
