import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterEach, describe, it } from 'node:test';
import { getApps } from 'firebase/app';
import firebaseCli from '../../../firebase.json';
import firebaseHosting from '../../../firebase.hosting.json';
import productionConfig from '../../../firebase-applet-config.json';
import {
  EXPECTED_PRODUCTION_DATABASE_ID,
  CANONICAL_INVITATION_HOSTING_SITE,
  CANONICAL_INVITATION_URL,
  EXPECTED_PRODUCTION_OAUTH_CLIENT_ID,
  EXPECTED_PRODUCTION_PROJECT_ID,
  EXPECTED_PRODUCTION_SENDER_ID,
  FIRESTORE_DATABASE_ID, PRODUCTION_APP_ID, PRODUCTION_PROJECT_ID,
  getGroupRepositoryDatabaseName, getRuntimeFirebaseEnvironment, resolveFirebaseEnvironment,
} from './firebaseEnvironment';
import { getFirestoreDB, initFirebase, matchesFirebaseAppIdentity } from './firebaseConfig';
import { processOutboxQueue, startOutboxWorker } from './outboxWorker';
import {
  IndexedDbGroupExpenseRepository, GROUP_REPOSITORY_DB_NAME, getGlobalGroupRepository,
} from '../../groupExpenseRepository/indexedDbRepository';
import { runLegacyLocalStorageMigration } from '../../groupExpenseRepository/migrationEngine';

const opened: IndexedDbGroupExpenseRepository[] = [];
const names: string[] = [];
afterEach(async () => {
  for (const repo of opened.splice(0)) repo.close();
  for (const name of names.splice(0)) {
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
  }
});

function repository(name: string): IndexedDbGroupExpenseRepository {
  names.push(name);
  const repo = new IndexedDbGroupExpenseRepository({ databaseName: name });
  opened.push(repo);
  return repo;
}

const VALID_TEST_PROD_OVERRIDE = {
  projectId: EXPECTED_PRODUCTION_PROJECT_ID,
  firestoreDatabaseId: EXPECTED_PRODUCTION_DATABASE_ID,
  authDomain: `${EXPECTED_PRODUCTION_PROJECT_ID}.firebaseapp.com`,
  messagingSenderId: EXPECTED_PRODUCTION_SENDER_ID,
  apiKey: 'AIzaSyTestFinSyncProductionKeyOnly',
  appId: `1:${EXPECTED_PRODUCTION_SENDER_ID}:web:testfinsyncapp`,
};

describe('Firebase environment safety', () => {
  it('keeps CLI, hosting, and rc manifests aligned with FinSync Ji production identity while isolating sandbox applet config', () => {
    const firebaserc = JSON.parse(
      fs.readFileSync(new URL('../../../.firebaserc', import.meta.url), 'utf8'),
    ) as { projects: { default: string } };
    assert.equal(firebaseCli.firestore[0].database, EXPECTED_PRODUCTION_DATABASE_ID);
    assert.equal(firebaserc.projects.default, EXPECTED_PRODUCTION_PROJECT_ID);
    assert.equal(firebaseHosting.hosting.site, CANONICAL_INVITATION_HOSTING_SITE);
    assert.equal(new URL(CANONICAL_INVITATION_URL).hostname, `${firebaseHosting.hosting.site}.firebaseapp.com`);
    for (const path of ['/join{,/}', '/split/join{,/}']) {
      assert.ok(firebaseHosting.hosting.rewrites.some(rule => rule.source === path && rule.destination === '/join.html'));
    }

    const repoManifests = JSON.stringify({ firebaserc, firebaseHosting });
    for (const forbidden of ['infinite-biplane-rzbz0', 'remixed-project-id', 'reference-bricolage-r5v9p']) {
      assert.equal(repoManifests.includes(forbidden), false);
    }

    if (productionConfig.projectId === EXPECTED_PRODUCTION_PROJECT_ID) {
      assert.equal(FIRESTORE_DATABASE_ID, EXPECTED_PRODUCTION_DATABASE_ID);
      assert.equal(PRODUCTION_PROJECT_ID, EXPECTED_PRODUCTION_PROJECT_ID);
      assert.equal(productionConfig.messagingSenderId, EXPECTED_PRODUCTION_SENDER_ID);
      assert.equal(productionConfig.oAuthClientId, EXPECTED_PRODUCTION_OAUTH_CLIENT_ID);
    } else {
      // AI Studio sandbox firebase-applet-config.json must fail closed for all production modes
      // while remaining usable in sandbox development mode with an isolated IndexedDB namespace.
      assert.equal(resolveFirebaseEnvironment('production').verified, false);
      assert.equal(resolveFirebaseEnvironment('production').name, 'offline');
      assert.equal(resolveFirebaseEnvironment('finsync-production').verified, false);
      assert.equal(resolveFirebaseEnvironment('finsync-production').name, 'offline');
      const sandboxDev = resolveFirebaseEnvironment('development');
      assert.equal(sandboxDev.verified, true);
      assert.equal(sandboxDev.name, 'development');
      assert.notEqual(getGroupRepositoryDatabaseName(sandboxDev), GROUP_REPOSITORY_DB_NAME);
    }
  });

  it('fails closed in production modes when genuine finsync-d4d73/(default) config is missing or wrong, and accepts complete valid override', () => {
    for (const mode of ['finsync-production', 'production']) {
      if (productionConfig.projectId !== EXPECTED_PRODUCTION_PROJECT_ID) {
        const fallback = resolveFirebaseEnvironment(mode);
        assert.equal(fallback.verified, false);
        assert.equal(fallback.name, 'offline');
        assert.equal(fallback.config, null);
      }

      const resolved = resolveFirebaseEnvironment(mode, undefined, false, VALID_TEST_PROD_OVERRIDE);
      assert.equal(resolved.verified, true);
      assert.equal(resolved.name, 'production');
      assert.equal(resolved.projectId, EXPECTED_PRODUCTION_PROJECT_ID);
      assert.equal(resolved.appId, VALID_TEST_PROD_OVERRIDE.appId);
      assert.equal(resolved.databaseId, EXPECTED_PRODUCTION_DATABASE_ID);
      assert.equal(getGroupRepositoryDatabaseName(resolved), GROUP_REPOSITORY_DB_NAME);
      assert.equal(matchesFirebaseAppIdentity({ options: resolved.config! }, resolved), true);
      assert.equal(matchesFirebaseAppIdentity({
        options: { ...resolved.config!, projectId: 'another-project' },
      }, resolved), false);
      assert.equal(matchesFirebaseAppIdentity({
        options: { ...resolved.config!, appId: 'another-app' },
      }, resolved), false);

      for (const badProject of ['infinite-biplane-rzbz0', 'remixed-project-id', 'reference-bricolage-r5v9p']) {
        assert.equal(
          resolveFirebaseEnvironment(mode, undefined, false, {
            ...VALID_TEST_PROD_OVERRIDE,
            projectId: badProject,
            authDomain: `${badProject}.firebaseapp.com`,
          }).verified,
          false,
        );
      }

      assert.equal(
        resolveFirebaseEnvironment(mode, undefined, false, {
          ...VALID_TEST_PROD_OVERRIDE,
          firestoreDatabaseId: 'wrong-database',
        }).verified,
        false,
      );

      assert.equal(
        resolveFirebaseEnvironment(mode, undefined, false, {
          ...VALID_TEST_PROD_OVERRIDE,
          appId: '1:792416638751:web:wrongsender',
        }).verified,
        false,
      );
    }
  });

  it('validates development mode cleanly and rejects placeholders or mismatched sender IDs', () => {
    assert.equal(
      resolveFirebaseEnvironment('development', undefined, false, {
        projectId: 'remixed-project-id',
        authDomain: 'remixed-project-id.firebaseapp.com',
        appId: '1:123:web:abc',
        apiKey: 'AIzaSyTestKey',
      }).verified,
      false,
    );
    assert.equal(
      resolveFirebaseEnvironment('development', undefined, false, {
        ...VALID_TEST_PROD_OVERRIDE,
        appId: '1:792416638751:web:wrongsender',
      }).verified,
      false,
    );
  });

  it('blocks test and unconfigured modes and rejects development identity overlap', () => {
    assert.equal(resolveFirebaseEnvironment('test').verified, false);
    assert.equal(resolveFirebaseEnvironment('unconfigured').verified, false);
    assert.equal(resolveFirebaseEnvironment('staging').verified, false);
    assert.equal(resolveFirebaseEnvironment('finsync-development').verified, false);
    assert.equal(resolveFirebaseEnvironment('finsync-development', {
      projectId: PRODUCTION_PROJECT_ID, appId: 'dev-app', apiKey: 'dev-key', authDomain: 'dev.example',
    }).verified, false);
    if (PRODUCTION_APP_ID) {
      assert.equal(resolveFirebaseEnvironment('finsync-development', {
        projectId: 'separate-dev', appId: PRODUCTION_APP_ID, apiKey: 'dev-key', authDomain: 'dev.example',
      }).verified, false);
    }
  });

  it('scopes configured development data while keeping development cloud access blocked', () => {
    const config = { projectId: 'separate-dev', appId: 'dev-app', apiKey: 'dev-key', authDomain: 'separate-dev.firebaseapp.com' };
    const development = resolveFirebaseEnvironment('finsync-development', config);
    assert.equal(development.verified, false);
    assert.equal(development.config, null);
    assert.equal(development.projectId, 'separate-dev');
    assert.notEqual(getGroupRepositoryDatabaseName(development), GROUP_REPOSITORY_DB_NAME);
    assert.notEqual(getGroupRepositoryDatabaseName(development), getGroupRepositoryDatabaseName(resolveFirebaseEnvironment('test')));
    assert.equal(resolveFirebaseEnvironment('finsync-development', config, true).verified, false);
  });

  it('keeps unscoped pending operations in the original IndexedDB namespace', async () => {
    const legacy = repository(GROUP_REPOSITORY_DB_NAME);
    const offline = repository(getGroupRepositoryDatabaseName(resolveFirebaseEnvironment('test')));
    await legacy.initialize();
    await offline.initialize();
    await legacy.createGroup(
      { id: 'isolation_group', name: 'Isolation', currency: 'INR', createdAt: 1000, updatedAt: 1000 },
      { localIdentityId: 'local_user', deviceId: 'device_1', authenticatedUploaderUid: 'uid_1' },
    );
    assert.equal((await legacy.listPendingOutbox({ limit: 10 })).items.length, 1);
    assert.equal((await offline.listPendingOutbox({ limit: 10 })).items.length, 0);
  });

  it('fails closed at startup and does not claim or migrate unscoped operations', async () => {
    const runtime = getRuntimeFirebaseEnvironment();
    assert.equal(runtime.verified, false);
    assert.equal(initFirebase(), null);
    assert.equal(getFirestoreDB(), null);
    assert.equal(getApps().length, 0);
    const stop = startOutboxWorker();
    await processOutboxQueue();
    stop();
    const result = await runLegacyLocalStorageMigration(getGlobalGroupRepository());
    assert.equal(result.success, false);
    assert.match(result.error || '', /Unscoped legacy data/);
    assert.equal(getApps().length, 0);
  });
});
