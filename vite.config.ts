import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import cloudLifecycleFlags from './src/services/firebase/cloudLifecycleFlags.json';
import { CANONICAL_INVITATION_HOSTING_SITE, CANONICAL_INVITATION_URL, WEB_INVITATION_JOIN_ROUTE } from './src/services/firebase/firebaseEnvironment';

const PLACEHOLDER_FIREBASE_PROJECT_IDS = [
  'remixed-project-id',
];

const FORBIDDEN_FIREBASE_PROJECT_IDS = [
  'infinite-biplane-rzbz0',
  'reference-bricolage-r5v9p',
  ...PLACEHOLDER_FIREBASE_PROJECT_IDS,
];

function validateProductionFirebaseConfiguration(rootDir: string, mode: string, env: Record<string, string>) {
  const readText = (relPath: string): string | null => {
    const full = path.join(rootDir, relPath);
    return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
  };

  const appletConfigRaw = readText('firebase-applet-config.json');
  if (!appletConfigRaw) {
    throw new Error('[FinSync Build Validation] Missing firebase-applet-config.json.');
  }
  const appletConfig = JSON.parse(appletConfigRaw) as Record<string, string>;
  const projectId = (appletConfig.projectId || '').trim();
  const databaseId = (appletConfig.firestoreDatabaseId || '(default)').trim();
  const authDomain = (appletConfig.authDomain || '').trim();

  if (!projectId) {
    throw new Error('[FinSync Build Validation] Missing projectId in firebase-applet-config.json.');
  }
  if (!authDomain) {
    throw new Error('[FinSync Build Validation] Missing authDomain in firebase-applet-config.json.');
  }

  if (mode === 'finsync-production') {
    if (projectId !== 'finsync-d4d73') {
      throw new Error(`[FinSync Build Validation] Expected firebase-applet-config.json projectId="finsync-d4d73", found "${projectId}".`);
    }
    if (databaseId !== '(default)') {
      throw new Error(`[FinSync Build Validation] Expected firestoreDatabaseId="(default)", found "${databaseId}".`);
    }
    if (authDomain !== 'finsync-d4d73.firebaseapp.com') {
      throw new Error(`[FinSync Build Validation] Invalid authDomain "${authDomain}".`);
    }

    const firebasercRaw = readText('.firebaserc');
    if (!firebasercRaw || !firebasercRaw.includes('"finsync-d4d73"') || !firebasercRaw.includes('"finsyncji"')) {
      throw new Error('[FinSync Build Validation] .firebaserc must target project "finsync-d4d73" and hosting site "finsyncji".');
    }

    const hostingRaw = readText('firebase.hosting.json');
    const invitationHosting = hostingRaw ? JSON.parse(hostingRaw).hosting : undefined;
    if (invitationHosting?.site !== CANONICAL_INVITATION_HOSTING_SITE) {
      throw new Error(`[FinSync Build Validation] firebase.hosting.json must target invitation hosting site "${CANONICAL_INVITATION_HOSTING_SITE}".`);
    }

    const capConfig = readText('capacitor.config.ts');
    if (!capConfig || !capConfig.includes("appId: 'com.finsync.app'")) {
      throw new Error('[FinSync Build Validation] capacitor.config.ts must specify appId "com.finsync.app".');
    }

    const manifestXml = readText('android/app/src/main/AndroidManifest.xml');
    if (!manifestXml || !manifestXml.includes('finsync-d4d73.firebaseapp.com') || !manifestXml.includes('android:path="/join"')) {
      throw new Error('[FinSync Build Validation] AndroidManifest.xml is missing FinSync Ji App Links verification for finsync-d4d73.firebaseapp.com/join.');
    }

    const gradleRaw = readText('android/app/build.gradle');
    if (!gradleRaw || !gradleRaw.includes('applicationId "com.finsync.app"')) {
      throw new Error('[FinSync Build Validation] android/app/build.gradle must specify applicationId "com.finsync.app".');
    }

    const googleServicesRaw = readText('android/app/google-services.json');
    if (googleServicesRaw) {
      if (!googleServicesRaw.includes('finsync-d4d73') || !googleServicesRaw.includes('com.finsync.app')) {
        throw new Error('[FinSync Build Validation] android/app/google-services.json does not match project "finsync-d4d73" and package "com.finsync.app".');
      }
    }
  }

  const filesToScan = [
    'firebase-applet-config.json',
    '.firebaserc',
    'firebase.hosting.json',
    'capacitor.config.ts',
    'android/app/src/main/AndroidManifest.xml',
    'android/app/src/main/res/values/firebase_applet_config.xml',
    'android/app/build.gradle',
    'android/app/google-services.json',
  ];
  const forbiddenIds = mode === 'finsync-production'
    ? FORBIDDEN_FIREBASE_PROJECT_IDS
    : PLACEHOLDER_FIREBASE_PROJECT_IDS;
  for (const rel of filesToScan) {
    const content = readText(rel);
    if (!content) continue;
    for (const forbidden of forbiddenIds) {
      if (content.includes(forbidden)) {
        throw new Error(`[FinSync Build Validation] Forbidden Firebase project identifier "${forbidden}" detected in ${rel}.`);
      }
    }
  }

  const effectiveApiKey = env.VITE_FINSYNC_PROD_API_KEY || appletConfig.apiKey || '';
  const effectiveAppId = env.VITE_FINSYNC_PROD_APP_ID || appletConfig.appId || '';
  const hasWebCredentials = Boolean(effectiveApiKey.trim() && effectiveAppId.trim());
  if (mode === 'finsync-production') {
    const sender = '134746432717';
    const effectiveProject = env.VITE_FINSYNC_PROD_PROJECT_ID || projectId;
    const effectiveDomain = env.VITE_FINSYNC_PROD_AUTH_DOMAIN || authDomain;
    const effectiveSender = env.VITE_FINSYNC_PROD_MESSAGING_SENDER_ID || appletConfig.messagingSenderId;
    const oauth = env.VITE_FINSYNC_PROD_OAUTH_CLIENT_ID || appletConfig.oAuthClientId || '';
    if (
      effectiveProject !== projectId || effectiveDomain !== authDomain || effectiveSender !== sender ||
      !/^AIza[A-Za-z0-9_-]{35}$/.test(effectiveApiKey.trim()) ||
      !/^1:134746432717:web:[a-f0-9]+$/i.test(effectiveAppId.trim()) ||
      !/^134746432717-[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(oauth.trim())
    ) {
      throw new Error('[FinSync Build Validation] Supply the genuine production Firebase web API key, web app ID, sender ID, and Google OAuth Web client ID for finsync-d4d73.');
    }
  }
  if (env.FINSYNC_REQUIRE_FULL_FIREBASE_CREDS === 'true' && !hasWebCredentials) {
    throw new Error(`[FinSync Build Validation] Strict production credentials required: provide genuine ${projectId} apiKey and appId before release build.`);
  }
  if ((mode === 'finsync-production' || mode === 'production') && !hasWebCredentials) {
    console.warn(
      `[FinSync Build Validation] WARNING: Web apiKey/appId are missing for ${projectId}; cloud sync will remain fail-closed offline until supplied.`,
    );
  }

  return { hasWebCredentials, projectId, databaseId };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '');
  let hasWebCredentials = false;
  let configuredProjectId = 'finsync-d4d73';
  let configuredDatabaseId = '(default)';
  return {
    base: './',
    plugins: [
      {
        name: 'finsync-firebase-environment-marker',
        buildStart() {
          const result = validateProductionFirebaseConfiguration(import.meta.dirname, mode, env);
          hasWebCredentials = result.hasWebCredentials;
          configuredProjectId = result.projectId;
          configuredDatabaseId = result.databaseId;
        },
        generateBundle(_, bundle) {
          const forbiddenIds = mode === 'finsync-production'
            ? FORBIDDEN_FIREBASE_PROJECT_IDS
            : PLACEHOLDER_FIREBASE_PROJECT_IDS;
          for (const [fileName, assetOrChunk] of Object.entries(bundle)) {
            const text = assetOrChunk.type === 'chunk'
              ? assetOrChunk.code
              : typeof assetOrChunk.source === 'string'
                ? assetOrChunk.source
                : Buffer.from(assetOrChunk.source).toString('utf8');
            for (const forbidden of forbiddenIds) {
              if (text.includes(forbidden)) {
                throw new Error(`[FinSync Build Validation] Forbidden Firebase project identifier "${forbidden}" leaked into bundle artifact ${fileName}.`);
              }
            }
          }
          this.emitFile({
            type: 'asset',
            fileName: 'finsync-firebase-environment.json',
            source: JSON.stringify({
              mode,
              projectId: configuredProjectId,
              databaseId: configuredDatabaseId,
              hostingSite: 'finsyncji',
              website: 'https://finsyncji.web.app',
              canonicalInvitationUrl: CANONICAL_INVITATION_URL,
              webInvitationJoinRoute: WEB_INVITATION_JOIN_ROUTE,
              androidAppId: 'com.finsync.app',
              ...cloudLifecycleFlags,
              hasWebCredentials,
            }, null, 2),
          });
        },
      },
      react(),
      {
        name: 'finsync-android-tailwind-sources',
        enforce: 'pre',
        transform(css, id) {
          if (id.replace(/\\/g, '/').endsWith('/src/index.css')) {
            return css + '\n@source not "../web";\n';
          }
        },
      },
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'fonts/DancingScript.ttf'],
        manifest: {
          id: '/',
          name: 'FinSync Ji',
          short_name: 'FinSync Ji',
          description: 'FinSync Ji - Log Split Track Analyse Grow. Offline-first Personal Finance & Investment Tracker.',
          theme_color: '#059669',
          background_color: '#0f172a',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          maximumFileSizeToCacheInBytes: 15 * 1024 * 1024,
          navigateFallback: '/index.html',
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: process.env.DISABLE_HMR !== 'true',
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      target: 'es2022',
      cssCodeSplit: true,
      minify: 'esbuild',
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('jspdf') || id.includes('html2canvas')) {
                return 'vendor-pdf';
              }
              if (id.includes('recharts')) {
                return 'vendor-charts';
              }
              if (id.includes('firebase')) {
                return 'vendor-firebase';
              }
              if (id.includes('lucide-react')) {
                return 'vendor-icons';
              }
              if (id.includes('react/') || id.includes('react-dom/') || id.includes('react-is/')) {
                return 'vendor-react';
              }
            }
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/api/yahoo': {
          target: 'https://query1.finance.yahoo.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/yahoo/, ''),
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'application/json',
          },
        },
        '/api/goldprice': {
          target: 'https://api.goldprice.dev',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/goldprice/, ''),
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'application/json',
          },
        },
      },
    },
  };
});
