import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const assets = join(root, 'android/app/src/main/assets');
const stamp = join(assets, 'finsync-production-assets.json');
const dist = join(root, 'dist');
const project = 'finsync-d4d73';
const packageName = 'com.finsync.app';
const markerName = 'finsync-firebase-environment.json';
const plugins = ['app', 'filesystem', 'haptics', 'keyboard', 'local-notifications', 'share', 'splash-screen'];

const json = file => JSON.parse(readFileSync(file, 'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');

function entries(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    const path = join(directory, item.name);
    if (item.isDirectory()) return entries(path);
    if (item.isFile()) return [path];
    throw new Error('Unexpected asset or source entry: ' + path);
  }).sort();
}

function fingerprints(directory, paths = entries(directory)) {
  return Object.fromEntries(paths.map(file => [
    relative(directory, file).split('\\').join('/'), digest(readFileSync(file)),
  ]));
}

function sourceDigest() {
  const inputs = [
    ...entries(join(root, 'src')),
    ...entries(join(root, 'public')),
    ...[
      'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts',
      'capacitor.config.ts', 'firebase-applet-config.json', '.firebaserc', 'firebase.hosting.json',
      'firestore.rules',
      'scripts/android-assets.mjs', 'android/app/build.gradle', 'android/app/src/main/AndroidManifest.xml',
      'android/app/google-services.json', '.env', '.env.local',
      '.env.finsync-production', '.env.finsync-production.local',
    ].map(name => join(root, name)).filter(existsSync),
  ].sort();
  const overrides = Object.entries(process.env)
    .filter(([name]) => name.startsWith('VITE_FINSYNC_PROD_') ||
      ['VITE_FINSYNC_ACCOUNT_DELETION_URL', 'VITE_FINSYNC_SUPPORT_EMAIL'].includes(name))
    .sort(([left], [right]) => left.localeCompare(right));
  return digest(JSON.stringify([fingerprints(root, inputs), overrides]));
}

function verifyNativeFirebase() {
  const path = join(root, 'android/app/google-services.json');
  if (!existsSync(path)) {
    throw new Error('Supply android/app/google-services.json from Firebase for finsync-d4d73 and com.finsync.app.');
  }
  const config = json(path);
  const client = config.client?.find(item => item.client_info?.android_client_info?.package_name === packageName);
  if (config.project_info?.project_id !== project || config.project_info?.project_number !== '134746432717' ||
      !/^1:134746432717:android:[a-f0-9]+$/i.test(client?.client_info?.mobilesdk_app_id ?? '')) {
    throw new Error('google-services.json must contain the genuine Android client for finsync-d4d73 and com.finsync.app.');
  }
}

function assetState(production) {
  const publicDir = join(assets, 'public');
  const marker = json(join(publicDir, markerName));
  const configPath = join(assets, 'capacitor.config.json');
  const pluginsPath = join(assets, 'capacitor.plugins.json');
  const config = json(configPath);
  const registry = json(pluginsPath);
  if (config.appId !== packageName || config.webDir !== 'dist' ||
      config.android?.webContentsDebuggingEnabled !== false || config.server?.url) {
    throw new Error('The Capacitor assets have an incorrect package, server URL, or WebView debug setting.');
  }
  if (!Array.isArray(registry) || plugins.some(name => !registry.some(
    item => item.pkg === '@capacitor/' + name && typeof item.classpath === 'string' && item.classpath.length > 0,
  ))) {
    throw new Error('Capacitor Android plugin registration metadata is incomplete.');
  }
  const index = readFileSync(join(publicDir, 'index.html'), 'utf8');
  const js = [...index.matchAll(/<script\b[^>]*\bsrc="([^"]+\.js)"/g)]
    .map(match => match[1]).filter(path => path.startsWith('./assets/'));
  if (js.length === 0 || js.some(path => !existsSync(resolve(publicDir, path)))) {
    throw new Error('The packaged index does not reference an available Vite JavaScript entry point.');
  }
  if (production) {
    const flags = json(join(root, 'src/services/firebase/cloudLifecycleFlags.json'));
    const rules = readFileSync(join(root, 'firestore.rules'), 'utf8');
    for (const [field, rule] of [
      ['cloudGroupDeletionEnabled', 'cloudDeletionEnabled'],
      ['cloudGroupCleanupEnabled', 'cloudCleanupEnabled'],
    ]) {
      const configured = new RegExp('function\\s+' + rule + '\\(\\)\\s*\\{\\s*return (true|false);\\s*\\}').exec(rules)?.[1];
      if (typeof flags[field] !== 'boolean' || configured !== String(flags[field]) || marker[field] !== flags[field]) {
        throw new Error('The Android assets and Firestore rules disagree on ' + field + '.');
      }
    }
    if (marker.mode !== 'finsync-production' || marker.projectId !== project ||
        marker.databaseId !== '(default)' || marker.androidAppId !== packageName || marker.hostingSite !== 'finsyncji' ||
        marker.hasWebCredentials !== true) {
      throw new Error('The packaged web assets lack a verified production Firebase environment marker.');
    }
  }
  return {
    publicFiles: fingerprints(publicDir),
    nativeMetadata: fingerprints(assets, [configPath, pluginsPath]),
  };
}

function verifyProductionAssets() {
  verifyNativeFirebase();
  if (!existsSync(stamp)) throw new Error('Production asset verification record is missing.');
  const expected = json(stamp);
  const actual = { sourceDigest: sourceDigest(), ...assetState(true) };
  if (JSON.stringify(expected) !== JSON.stringify(actual)) {
    throw new Error('Packaged production assets are stale or have changed since synchronization.');
  }
}

function run(script, args) {
  execFileSync(process.execPath, [join(root, script), ...args], { cwd: root, stdio: 'inherit' });
}

function build(production) {
  const input = production ? sourceDigest() : undefined;
  if (production) verifyNativeFirebase();
  run('node_modules/vite/bin/vite.js', production ? ['build', '--mode', 'finsync-production'] : ['build']);
  rmSync(stamp, { force: true });
  run('node_modules/@capacitor/cli/bin/capacitor', ['sync', 'android']);
  const state = assetState(production);
  for (const [file, hash] of Object.entries(fingerprints(dist))) {
    if (state.publicFiles[file] !== hash) throw new Error('Packaged asset differs from the newly built bundle: ' + file);
  }
  if (production) {
    if (input !== sourceDigest()) throw new Error('Production inputs changed during the build.');
    writeFileSync(stamp, JSON.stringify({ sourceDigest: input, ...state }, null, 2) + '\n');
    verifyProductionAssets();
  }
}

try {
  const command = process.argv[2];
  if (command === 'build') build(true);
  else if (command === 'local') build(false);
  else if (command === 'verify') verifyProductionAssets();
  else if (command === 'verify-debug') assetState(false);
  else throw new Error('Unknown Android asset command.');
  console.log('Android assets verified.');
} catch (error) {
  console.error('[FinSync Android assets] ' + error.message);
  console.error('Use npm run build:android:production for release or npm run build:android:local for local debug.');
  process.exitCode = 1;
}
