import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';

const ROOT = process.cwd();

const PUBLIC_ENTRY_FILES = [
  'web/main.tsx',
  'web/WebApp.tsx',
  'web/pages/HomePage.tsx',
  'web/pages/PrivacyPage.tsx',
  'web/pages/TermsPage.tsx',
  'web/components/web/LegalDocumentPage.tsx',
  'web/pages/PublicSupportPage.tsx',
  'web/components/web/SiteHeader.tsx',
  'web/components/web/SiteFooter.tsx',
  'web/components/web/DownloadAppModal.tsx',
];

const FORBIDDEN_STARTUP_MODULES = [
  /firebaseConfig/,
  /authService/,
  /GroupExpenseContext/,
  /indexedDbRepository/,
  /useGroupExpenses/,
  /outboxWorker/,
  /from\s+['"]firebase\//,
  /@capacitor\//,
  /AppContext/,
];

describe('Homepage Startup & Personal Finance Isolation', () => {
  it('ensures public entry files do not statically import Firebase, IDB repositories, or personal finance modules', async () => {
    for (const relPath of PUBLIC_ENTRY_FILES) {
      const content = await readFile(path.join(ROOT, relPath), 'utf8');
      for (const pattern of FORBIDDEN_STARTUP_MODULES) {
        assert.equal(
          pattern.test(content),
          false,
          `${relPath} must not reference or import ${pattern}`
        );
      }
    }
  });

  it('lazy-loads SplitAppRoot only inside WebApp.tsx for /split routes', async () => {
    const appContent = await readFile(path.join(ROOT, 'web/WebApp.tsx'), 'utf8');
    assert.match(appContent, /React\.lazy\(\(\)\s*=>\s*import\(['"]\.\/pages\/SplitAppRoot['"]\)\)/);
  });
});
