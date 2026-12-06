import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const playFingerprint = '03:C8:36:D3:F0:6C:E3:57:0E:1A:95:C8:19:93:E5:14:BA:8D:E7:CA:FD:66:24:58:F4:A3:A6:C6:2B:03:F3:D9';
const debugFingerprint = JSON.parse(read('./assetlinks.debug.json'))[0].target.sha256_cert_fingerprints[0];

test('both invitation hosts retain the Play-only association and compatible Android paths', () => {
  const hosting = JSON.parse(read('../firebase.hosting.json')).hosting;
  const website = JSON.parse(read('../firebase.web.json')).hosting;
  const statements = JSON.parse(read('./public/.well-known/assetlinks.json'));
  const manifest = read('../android/app/src/main/AndroidManifest.xml');
  assert.equal(hosting.site, 'finsync-d4d73');
  assert.equal(hosting.public, 'hosting-invitations/public');
  assert.equal(website.target, 'group-web');
  assert.deepEqual(hosting.rewrites.map(rule => rule.source), ['/join{,/}', '/split/join{,/}']);
  assert.deepEqual(website.rewrites.slice(0, 2).map(rule => [rule.source, rule.destination]),
    [['/join{,/}', '/index.html'], ['/split/join{,/}', '/index.html']]);
  assert.ok(website.headers.some(rule => rule.source === '/.well-known/assetlinks.json' &&
    rule.headers.some(header => header.key === 'Content-Type' && header.value === 'application/json')));
  assert.deepEqual(statements, [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: 'com.finsync.app',
      sha256_cert_fingerprints: [playFingerprint] },
  }]);
  assert.ok(!read('./public/.well-known/assetlinks.json').includes(debugFingerprint));
  for (const host of ['finsync-d4d73.firebaseapp.com', 'finsyncji.web.app']) {
    assert.match(manifest, new RegExp(`<intent-filter android:autoVerify="true">[\\s\\S]*?<data android:host="${host.replaceAll('.', '\\.')}" \\/>[\\s\\S]*?<data android:path="/join" \\/>[\\s\\S]*?<data android:path="/join/" \\/>[\\s\\S]*?<data android:path="/split/join" \\/>[\\s\\S]*?<data android:path="/split/join/" \\/>[\\s\\S]*?<\\/intent-filter>`));
  }
});

test('browser fallback carries the same token or joining code to the website', () => {
  const script = read('./public/join.js');
  const page = read('./public/join.html');
  assert.match(page, /id="join-web"[^>]+href="https:\/\/finsyncji\.web\.app\/split\/join"/);
  const run = search => {
    const button = { hidden: true, addEventListener() {} };
    const webLink = { href: 'https://finsyncji.web.app/split/join' };
    const status = { textContent: '' };
    runInNewContext(script, {
      document: { getElementById: id => ({ 'copy-invitation': button, 'join-web': webLink,
        'copy-status': status })[id] },
      window: { location: { search } }, navigator: {}, URL, URLSearchParams,
    });
    return { button, webLink, status };
  };
  const token = 'SyntheticHostingTestToken1234';
  assert.equal(run(`?token=${token}`).webLink.href,
    `https://finsyncji.web.app/split/join?token=${token}`);
  assert.equal(run('?code=K7M9-P2QR').webLink.href,
    'https://finsyncji.web.app/split/join?code=K7M9-P2QR');
  assert.equal(run('?token=short').webLink.href, 'https://finsyncji.web.app/split/join');
  assert.equal(run(`?token=${token}&token=other`).webLink.href,
    'https://finsyncji.web.app/split/join');
});
