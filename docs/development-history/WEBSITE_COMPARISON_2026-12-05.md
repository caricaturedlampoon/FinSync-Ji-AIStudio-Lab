# Website comparison evidence — 5 December 2026

## Scope and method

This is the focused, read-only restoration-equivalence audit requested after the exact Motion peer correction. No Hosting deployment, Firebase write, browser automation, application-source change, dependency change, branch switch, commit, push, or production-data mutation was performed.

The primary repository remained `C:\Users\Abhishek Singh\Documents\FinSync Ji Unified`, on `main` at `276690efb8a4e7278e295ec19fa9b0d90a32cfa3`. The stable tag `v1.0.9-baseline` still resolves to the same commit. Existing pending changes were preserved.

Three states were compared:

- **A — deployed:** finalized live release `1796403200234000`, Hosting version `dd51aeeb06b12c1f`, released 2026-12-04 at `https://finsyncji.web.app`.
- **B — stable baseline:** isolated archive checkout of tag `v1.0.9-baseline` / commit `276690efb8a4e7278e295ec19fa9b0d90a32cfa3`, built at `C:\Users\Abhishek Singh\Documents\Codex\work\finsync-baseline-archive-20261205-124225`.
- **C — corrected local:** the existing current `dist-group-web/` output produced with `@emotion/is-prop-valid@1.4.0` and its locked `@emotion/memoize@0.9.0` dependency.

## Three-way build summary

| State | Build result | Public files | Raw bytes | Notes |
|---|---|---:|---:|---|
| A deployed | Finalized release | 27 | 1,924,620 | Existing complete public inventory and release metadata reused; Hosting API recheck returned 401. |
| B baseline | `npm ci` then `npm run build:web` PASS | 27 | 1,925,323 | `npm ci` added 1,179 packages; same Node 24.22.3/npm 11.19.1 environment. |
| C corrected | Existing build integrity verified | 27 | 1,925,927 | Local manifest matches all 27 files exactly; recorded gzip estimate remains 590,247 bytes. |

The controlled baseline build completed with Vite 6.4.6, 1,752 transformed modules, and only the already-recorded Capacitor/file-service dynamic-import warnings. The current manifest has 27/27 exact file/hash matches against `WEBSITE_LOCAL_MANIFEST_2026-12-05.json`.

## B versus C — dependency correction isolation

The working-tree diff from the stable tag contains only documentation and the approved direct dependency correction: `@emotion/is-prop-valid@1.4.0`, with `@emotion/memoize@0.9.0` added by the lockfile. No `src/`, `web/`, `firestore.rules`, Hosting configuration, or build configuration source changed.

Both builds have the same 27 output paths by role. After replacing content-hashed filenames in import references, the main entry, account-deletion panel, Split workspace, and all web helper chunks are byte-identical. CSS, React vendor, Workbox, static assets, and Firebase environment output are also unchanged.

The only B-to-C content-size change is `vendor-firebase`: 585,247 → 585,851 bytes (+604), with a new content hash. The installed Firebase package and representative Firebase module files are identical in both clean dependency trees, and neither bundle contains the Emotion implementation. This is a Rollup/Vite graph/chunk-output consequence of adding the missing direct Motion peer, not a Firebase source or application-logic change. The other generated bundle changes are filename/reference churn caused by that graph change.

The Motion package declares `@emotion/is-prop-valid` as an optional peer and its CommonJS implementation contains a guarded `require("@emotion/is-prop-valid")` path. The application imports `motion/react` in three shared components. `npm ls` confirms the peer is absent in B and installed at 1.4.0 in C.

## A versus B — deployed release versus exact stable source

The deployed release is not byte-identical to the fresh stable build, but every observed difference is accounted for:

- 16 public files match B byte-for-byte by role, including the deployed Firebase vendor bundle, React vendor, CSS, Workbox files, brand image, PWA icons, manifest, environment marker, verification file, and four web helper chunks.
- `BrowserAccountDeletionPanel`, `SplitAppRoot`, and the 8.85 kB web helper become byte-identical to B after replacing the deployed/current hashed import names with B’s names.
- `index.html` is the same shell as B after line-ending normalization and remapping the main bundle name. The deployed shell points to `index-CdjumQfZ.js`; B points to `index-Q81kn3Oo.js`.
- The deployed main entry is 120,270 bytes versus 120,790 bytes in B. After hashed-reference remapping, the localized difference is in Vite’s generated module-preload helper variable allocation (`a`/`r`/`u` naming), not in the application route or legal/help source modules. This is build-tool/minifier output, not a restoration-source change.
- `sw.js` contains the expected entry-shell reference for each state. Its precache revision differs because the generated HTML bytes and main-bundle reference differ; Workbox and the precache set remain the same ten entries.
- `.well-known/assetlinks.json`, `icon.svg`, `llms.txt`, `robots.txt`, and `sitemap.xml` have different raw hashes and sizes because A serves LF line endings while B/C serve CRLF. After line-ending normalization, their contents are identical. The asset-links JSON still names package `com.finsync.app` and the same Play certificate fingerprint.

The exact A-to-C raw-size delta is 1,307 bytes: +125 bytes from the five LF/CRLF static files, +58 bytes from the HTML shell’s line endings, +520 bytes from the deployed versus baseline generated entry helper, and +604 bytes from the corrected-build Firebase vendor chunk. This reconciles the complete observed size difference: 1,924,620 → 1,925,927 bytes.

## Inventory, caching, and fallback evidence

The existing Hosting evidence lists 29 version entries: 27 public application files plus two Firebase-reserved `__/firebase/init.*` entries. The public inventory was re-fetched by URL and all 27 deployed files returned HTTP 200 with the recorded hashes. A direct authenticated Hosting API recheck of the version file list returned 401, so the two reserved-entry details rely on the valid prior report rather than a new API response.

The ten B/C hashed application filenames are absent from A because A serves its own ten older hashed names. Requests for those newer names resolve to the normal SPA `index.html` fallback, not JavaScript bytes. This is expected Hosting rewrite/cache behavior and is not evidence that the deployed site serves a broken bundle.

## Legal, help, public, and invitation content

The baseline and corrected source hashes are identical for both root legal documents, `PrivacyPage`, `TermsPage`, `LegalDocumentPage`, `PublicSupportPage`, `WebApp`, and `webRoutes`. The deployed main entry contains the actual legal titles, revision date, first policy/terms sections, help headings, deletion instructions, support email, Join Group text, and `/split/join` routing marker. This verifies the deployed bundle contains the expected public content rather than only returning successful status codes.

Read-only live requests returned `200 text/html` for `/`, `/help`, `/privacy`, `/terms`, `/split`, `/split/join`, `/join`, `/delete-account`, `/privacy-policy`, and `/terms-of-service`. Static resources returned 200 with expected content types in the prior evidence and current fetches. The raw public text/static content is semantically identical to B/C after line-ending normalization. Invitation routing remains represented by the unchanged `webRoutes` implementation and the deployed `/split/join` marker.

This is content and route verification from source, generated bundles, and HTTP responses. It does not claim visual DOM equivalence or authenticated runtime behavior; browser automation was explicitly prohibited and the historical browser smoke result remains separate.

## Focused functional assurance

The stable-tag diff confirms no application implementation, financial logic, authentication, Firestore rules, permissions, routing, or synchronization source changed in this correction. Existing valid evidence is reused: clean corrected `npm ci`, Vite startup/module resolution, TypeScript checks, web tests 6/6 PASS, repository tests 54/54 PASS, and successful website production builds. Comprehensive application testing and the discontinued browser automation programme were not repeated.

## Classification

- Website development environment readiness: **PASS**.
- Dependency reproducibility: **PASS** — corrected clean install restores the exact peer; baseline clean install reproduces the pre-correction tree.
- Stable baseline build reproduction: **PASS** — isolated tagged checkout built successfully.
- Production website availability: **PASS** — finalized release and all checked public routes/resources returned successfully.
- Complete deployed inventory verification: **PASS for the 27-file public application inventory**; the authenticated API recheck is **PARTIAL** because it returned 401, with the prior 29-entry evidence reused.
- Dependency correction impact: **EXPLAINED** — direct Emotion peer restoration changes the generated vendor/chunk graph only; no application source or Firebase package changed.
- Legal/public content equivalence: **PASS for source, generated content markers, semantic static content, and route delivery**; visual/rendered DOM equivalence remains unclaimed.
- Explanation of generated file differences: **PASS** — hashes, references, line endings, service-worker revisions, and generated preload/minifier output account for every observed difference.
- Website restoration verification: **COMPLETE** — no unexpected restoration-related regression or unexplained generated-file difference was identified.
- Historical end-to-end functional verification: **PARTIAL** — preserve the historical 10/19 browser smoke result; do not reclassify it as complete.

## Redeployment decision and remaining limits

Redeployment is not necessary to establish restoration equivalence and was not authorized. It is recommended only if the owner wants the live site to receive the corrected dependency build and its new hashed assets. That would be a separate explicit Hosting operation.

Remaining limits are the lack of visual/authenticated browser verification, the 401 Hosting API recheck, and the historical 10/19 browser smoke limitation. None leaves an unexplained build or content difference in this focused audit.
