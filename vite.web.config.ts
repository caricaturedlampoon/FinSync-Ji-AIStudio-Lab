import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import { resolveFirebaseEnvironment } from './src/services/firebase/firebaseEnvironment';
import { VitePWA } from 'vite-plugin-pwa';

const publicAssets = [
  ['public/icon.svg', 'icon.svg'],
  ['public/pwa-192x192.png', 'pwa-192x192.png'],
  ['public/pwa-512x512.png', 'pwa-512x512.png'],
  ['public/google7f80aca0bb593cec.html', 'google7f80aca0bb593cec.html'],
  ['public/robots.txt', 'robots.txt'],
  ['public/sitemap.xml', 'sitemap.xml'],
  ['public/llms.txt', 'llms.txt'],
  ['web/public/assets/brand-logo.png', 'assets/brand-logo.png'],
  ['hosting-invitations/public/.well-known/assetlinks.json', '.well-known/assetlinks.json'],
] as const;

export default defineConfig(({ mode }) => {
  const shellScripts = new Set<string>();
  const env = loadEnv(mode, import.meta.dirname, 'VITE_FINSYNC_PROD_');
  const firebase = resolveFirebaseEnvironment(mode, undefined, false, {
    projectId: env.VITE_FINSYNC_PROD_PROJECT_ID,
    appId: env.VITE_FINSYNC_PROD_APP_ID,
    apiKey: env.VITE_FINSYNC_PROD_API_KEY,
    authDomain: env.VITE_FINSYNC_PROD_AUTH_DOMAIN,
    storageBucket: env.VITE_FINSYNC_PROD_STORAGE_BUCKET,
    messagingSenderId: env.VITE_FINSYNC_PROD_MESSAGING_SENDER_ID,
    oAuthClientId: env.VITE_FINSYNC_PROD_OAUTH_CLIENT_ID,
  });
  return {
    root: path.resolve(import.meta.dirname, 'web'),
    publicDir: path.resolve(import.meta.dirname, 'web/public'),
    envDir: import.meta.dirname,
    cacheDir: path.resolve(import.meta.dirname, 'node_modules/.vite-web'),
    base: '/',
    plugins: [
      {
        name: 'finsync-firebase-environment-marker',
        generateBundle() {
          const onlineFeaturesEnabled = firebase.verified;
          this.emitFile({
            type: 'asset',
            fileName: 'finsync-firebase-environment.json',
            source: JSON.stringify({ mode, onlineFeaturesEnabled }),
          });
        },
      },
      {
        name: 'finsync-website-assets',
        generateBundle(_, bundle) {
          for (const [source, fileName] of publicAssets) {
            this.emitFile({ type: 'asset', fileName, source: readFileSync(path.resolve(import.meta.dirname, source)) });
          }

          function addShellScript(fileName: string) {
            const chunk = bundle[fileName];
            if (chunk?.type !== 'chunk' || shellScripts.has(fileName)) return;
            shellScripts.add(fileName);
            chunk.imports.forEach(addShellScript);
          }
          for (const file of Object.values(bundle)) {
            if (file.type === 'chunk' && (file.isEntry || file.name.startsWith('workbox-window.'))) {
              addShellScript(file.fileName);
            }
          }
        },
      },
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeManifestIcons: false,
        manifest: {
          id: '/',
          name: 'FinSync Ji',
          short_name: 'FinSync Ji',
          description: 'FinSync Ji — Personal Finance Companion & Standalone Split Expenses Web App.',
          theme_color: '#059669',
          background_color: '#f8fafc',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          globPatterns: ['index.html', 'manifest.webmanifest', 'pwa-*.png', 'assets/**/*.{css,js}', 'assets/brand-logo.png'],
          manifestTransforms: [entries => ({
            manifest: entries.filter(({ url }) => !url.endsWith('.js') || shellScripts.has(url)),
            warnings: [],
          })],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/\.well-known\//],
          runtimeCaching: [
            {
              urlPattern: /\/assets\/[^/]+\.(js|css)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'finsync-assets-cache',
                expiration: {
                  maxEntries: 50,
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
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
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@src': path.resolve(import.meta.dirname, 'src'),
      },
    },
    build: {
      outDir: path.resolve(import.meta.dirname, 'dist-group-web'),
      emptyOutDir: true,
      copyPublicDir: false,
      target: 'es2022',
      cssCodeSplit: true,
      minify: 'esbuild',
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (id.includes('firebase')) {
                return 'vendor-firebase';
              }
              if (/\/node_modules\/(react|react-dom|react-is)\//.test(id)) {
                return 'vendor-react';
              }
            }
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      port: 3001,
      fs: { allow: [import.meta.dirname] },
    },
  };
});
