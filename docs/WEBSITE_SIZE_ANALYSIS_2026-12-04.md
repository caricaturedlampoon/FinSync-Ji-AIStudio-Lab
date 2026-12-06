# FinSync Ji website size optimization

The production website output dropped from **5,765,004 bytes** to **1,752,286 bytes**, a reduction of **4,012,718 bytes (69.6%)**.

## Before and after

| Measure | Baseline | Optimized |
| --- | ---: | ---: |
| Deployment files | 26 | 18 |
| Deployment on disk | 5,765,004 | 1,752,286 |
| JavaScript raw | 3,001,017 | 1,496,410 |
| JavaScript gzip | 754,514 | 387,040 |
| JavaScript Brotli | 698,559 | 360,894 |
| CSS raw | 120,571 | 107,997 |
| CSS gzip | 17,725 | 16,169 |
| CSS Brotli | 15,391 | 14,261 |
| Images and icons | 2,479,309 | 143,901 |
| Locally deployed fonts | 133,636 | 0 |
| Service-worker precache, unique files | 20 | 9 |
| Service-worker precache, raw bytes | 5,579,567 | 491,546 |
| Cold homepage transfer | 1,584,995 | 164,585 |
| Additional transfer opening Group Expenses | 294,090 | 297,882 |
| Cold homepage followed by Group Expenses | 1,879,085 | 462,467 |

Sizes are in bytes except file counts. Both production builds ran through `npm run build:web`. Deployment size is the sum of files on disk. JavaScript includes the worker scripts. Compressed bundle sizes use independent gzip and Brotli encodes of each file, with Brotli quality 5. The precache counts unique URLs in each generated worker manifest.

The transfer figures are measured same-origin response bodies from local Chrome. The local server gzip-compressed HTML, JavaScript and CSS, served PNGs as stored, and excluded headers, external fonts and service-worker installation traffic. The cold homepage fell 89.6%. Opening Group Expenses added 3,792 more bytes than the baseline increment because workspace icons move out of the public bundle and load with the workspace. The combined journey fell 75.4%. The existing Plus Jakarta Sans and JetBrains Mono declarations are still remote. Their live transfer was outside the isolated run.

## Static assets and duplicates

The website now emits an explicit set of static assets. Vite no longer copies Android's whole public folder. The web logo is a 256 × 256 PNG resampled from the existing 1254 × 1254 artwork. The site, favicon, Apple touch icon and HTML report all load this one file. The 192 px and 512 px PWA icons are unchanged. The 512 px icon provides both normal and maskable purposes, using the same bytes as before.

The release `/.well-known/assetlinks.json` is emitted from the canonical invitation-host asset. Its SHA-256 matches that source, the website Hosting configuration includes the dot-directory, and the service worker leaves the JSON outside its HTML fallback. The existing SEO, Open Graph, theme and PWA metadata remain in place.

| Baseline files | Evidence and disposition |
| --- | --- |
| `assets/aistudio/app_logo.png`, `assets/ic_launcher.png` | Identical SHA-256 beginning `e506e81a`. Each was 1,170,784 bytes. Both website paths were replaced by the single 60,569-byte logo. |
| `pwa-512x512.png`, `pwa-maskable-512x512.png` | Identical SHA-256 beginning `2066674c`. The normal and maskable entries now use the same 512 px file. The separate 192 px resolution remains. |
| `fonts/DancingScript.ttf`, `fonts/DancingScript-OFL.txt`, `beep.wav` | Removed from website output. The Android public sources, font license and sound remain in place. |
| Full-size brand images, maskable PNG and Android vector logo | Retained for the Android app and its reporting or install assets. The Android embedded report logo does not hash to the website PNG and remains independent. |

Zero production files had duplicate SHA-256 hashes after the change. The two legal documents remain distinct and are each included once. No source asset was deleted. The production inventory contains no packages for Android installation, source maps, tests, fixtures, reports, backup copies, old legal files, private config files or obsolete worker files. The generated public environment marker remains.

## Dependency and caching changes

- The public entry previously imported the full Lucide catalogue and the PDF vendor chunk. The nine website category icons now use named imports. Rollup tree-shakes the rest of Lucide and keeps workspace icons in its lazy route.
- The browser's supported PDF action already invoked the browser print dialog. Removing unused vector and raster helpers from the website variant eliminated emitted jsPDF, html2canvas, DOMPurify, canvg, SVG-path and related PDF-only code. The remaining HTML, CSV and browser print code is small and stays with the workspace for offline use. The Android exporter stays in place.
- The public pages and legal documents have no static workspace or Firebase import. Group Expenses still lazy-loads. The public account deletion instructions load the deletion panel only after direct deletion is requested.
- The optimized graph has one React dependency tree and one Firebase runtime bundle. It excludes Android personal finance, investments, loans, onboarding, tours, biometric UI, Android Settings, Drive backup and native-only Capacitor plugin packages. The shared Capacitor core, native-Google adapter and small Drive token cleanup remain because the existing shared authentication and deletion code use them. The shared Firebase configuration still brings in the Firebase Storage registration side effect.

Tailwind scans the two shared components the website actually renders. The public install precaches the public shell, icons and logo. Hashed workspace scripts go into the runtime cache when Group Expenses is opened. A direct visit also warms assets loaded before the worker took control. A browser that has only visited public pages needs connectivity to open the workspace for the first time. Once the workspace is cached, local groups and reports work offline. The service-worker precache fell 91.2%.

## Largest production files

| Rank | Baseline | Bytes | Optimized | Bytes |
| ---: | --- | ---: | --- | ---: |
| 1 | `assets/ic_launcher.png` | 1,170,784 | `assets/vendor-firebase-BrlV0Yig.js` | 585,247 |
| 2 | `assets/aistudio/app_logo.png` | 1,170,784 | `assets/SplitAppRoot-8AYrsHrS.js` | 322,015 |
| 3 | `assets/vendor-icons-CCzoK_He.js` | 792,560 | `assets/browserAccountDeletionLock-C4NYA8y1.js` | 300,659 |
| 4 | `assets/vendor-firebase-BrlV0Yig.js` | 585,247 | `assets/vendor-react-Cy0_spfs.js` | 142,919 |
| 5 | `assets/vendor-pdf-BIrfizjX.js` | 561,819 | `assets/index-BjmFMOxt.css` | 107,997 |
| 6 | `assets/SplitAppRoot-sm81SehS.js` | 304,627 | `assets/index-B3Up8NWT.js` | 107,053 |
| 7 | `assets/browserAccountDeletionLock-C4NYA8y1.js` | 300,659 | `assets/brand-logo.png` | 60,569 |
| 8 | `assets/index.es-2RYO6tuh.js` | 159,777 | `pwa-512x512.png` | 54,409 |
| 9 | `assets/vendor-react-CX2wUx9u.js` | 143,049 | `workbox-15d4b42e.js` | 21,863 |
| 10 | `fonts/DancingScript.ttf` | 133,636 | `icon.svg` | 19,677 |
| 11 | `assets/index-BQ6OQtgH.css` | 120,571 | `pwa-192x192.png` | 9,246 |
| 12 | `assets/index-RvAV0ZQ0.js` | 91,377 | `assets/BrowserAccountDeletionPanel-CgqfwF_C.js` | 8,844 |
| 13 | `pwa-512x512.png` | 54,409 | `assets/workbox-window.prod.es5-BBnX5xw4.js` | 5,748 |
| 14 | `pwa-maskable-512x512.png` | 54,409 | `index.html` | 3,158 |
| 15 | `workbox-18e860bb.js` | 22,311 | `sw.js` | 2,062 |
| 16 | `beep.wav` | 22,094 | `manifest.webmanifest` | 447 |
| 17 | `assets/purify.es-BwoZCkIS.js` | 22,028 | `.well-known/assetlinks.json` | 323 |
| 18 | `icon.svg` | 19,677 | `finsync-firebase-environment.json` | 50 |
| 19 | `pwa-192x192.png` | 9,246 | — | — |
| 20 | `assets/BrowserAccountDeletionPanel-DVPXJswh.js` | 8,912 | — | — |

## Verification and deployment readiness

| Check | Result |
| --- | --- |
| Website TypeScript, tests and Vite | `npm run lint:web`, `npm run test:web` and `npm run build:web` passed. All 6 website tests passed. |
| Targeted regressions | 30 tests passed for invitations, legal registration and browser account deletion. Firebase used mocks where needed. |
| Android TypeScript and Vite | `npm run lint` and `npm run build` passed independently. Android assets and production source were outside this change. |
| Browser | Isolated Chrome checks passed. |

The verification browser used a production-style `web-local` build with Firebase disabled. At 390 px, Chrome rendered Home, Privacy Policy, Terms of Service, Help and Guide, public account deletion, its direct opt-in state, Group Expenses and the invitation route. It loaded the resized logo, manifest icons and association JSON with the expected MIME types and retained the same font declarations. No workspace chunks or financial IndexedDB appeared during public navigation. With the origin unavailable and HTTP caching disabled, the opened workspace reloaded, created a local group, recovered it from IndexedDB after another reload and produced HTML preview, CSV content and a browser print call. There were zero missing application assets, Firebase requests or uncaught exceptions in this smoke run.

Chrome also requested its optional default favicon when viewing the raw association JSON directly. The application HTML declares and loads its own logo favicon. The JSON returned `application/json` with the service worker controlling the site. Google-hosted fonts were blocked during the smoke run, which verified the configured font stacks and fallback layout.

The optimized `dist-group-web/` is ready for the existing website Hosting deployment step from a local build and asset perspective. The hosted service-worker update, association delivery on the published domain and live Firebase behavior remain unverified. Potential further work is limited to measuring the external font transfer before considering self-hosting and reviewing the shared Firebase Storage side effect separately.
