# FinSync Ji build and asset workflow

This document describes authoritative product build and release procedures as
reference material. Production Hosting and Firestore deployment commands below
are authoritative-repository-only procedures and are prohibited within the
independent AI Studio Lab. Retaining them here does not authorize execution.

The permanent development policy is in [AGENTS.md](AGENTS.md); machine prerequisites and clean-computer restoration are in [REQUIREMENTS.md](REQUIREMENTS.md); current source, asset, APK, website, and rules states are in [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md). Use the checked-in scripts and Gradle files for exact behavior.

## One repository, two build targets

- Shared React/TypeScript Group Expenses logic lives in src/. Android uses the root Vite configuration and Capacitor; website uses vite.web.config.ts and web/. A shared source change can affect both outputs.
- Android Vite output is dist/. Capacitor packages prepared files from android/app/src/main/assets/public/. Native project is android/ and package is com.finsync.app.
- Website output is dist-group-web/. Firebase Hosting target group-web is configured by firebase.web.json.
- Personal accounts, debts, and transactions are Android-local. The website exposes public pages and authorized Group Expenses, without the personal ledger.

## Android Studio routine

1. Open the android/ directory in Android Studio. Gradle Sync synchronizes configuration only.
2. After relevant src/ or build-input changes, prepare production web assets explicitly from the repository root with npm run build:android:production.
3. Run node scripts/android-assets.mjs verify. This checks the production source fingerprint and copied assets. The lightweight debug structural check does not by itself establish source freshness.
4. Run normally in Android Studio for incremental native compilation/installation, or package the existing prepared assets through the APK/AAB build action. Gradle verification tasks fail with an actionable instruction when required assets are missing or stale; they must not launch Vite, npm builds, or Capacitor sync automatically.

The user handles final APK/AAB generation, installation, and physical testing unless explicitly delegated. Keep source version, prepared assets, generated APK, and installed APK identity as separate evidence. Preserve the tracked Capacitor splash plugin fork, effective settings.gradle override, native splash/branding, contact picker, and signing setup. Do not regenerate android/ as routine repair.

`FinSyncContactsPlugin.java` is tracked under `android/app/src/main/java/com/finsync/app/` and explicitly registered by `MainActivity`; it uses the phone-specific single-contact Android `ACTION_PICK` provider and declares no contacts permission. The selected contact only populates the existing review form and is not saved until confirmation. Capacitor sync must preserve tracked native source and registration. Release R8 code optimization and optimized resource shrinking are enabled on AGP 8.13; debug builds are unminified. Capacitor supplies plugin consumer rules, while app rules retain named bridge entry points and runtime annotation attributes. Before claiming release compatibility, inspect a signed release APK/AAB and Play-generated APK on installed devices, including plugin discovery, contact URI reading, and splash. Keep Play signing and independent asset preparation unchanged.

Every application-owned Capacitor plugin follows the same permanent integration contract: tracked source, explicit `MainActivity` registration, stable `@CapacitorPlugin` bridge name/methods, and a targeted R8 keep rule for the plugin and reflection-dependent callbacks. `FinSyncInsetsPlugin` is included in this contract. `npm run build:android:production`/Capacitor sync must retain these files and registrations; clean Gradle debug, optimized release, signed AAB, and Play-generated APK checks must verify them without manual copying or broad keep rules.

The tracked `MainActivity` uses `WindowCompat.enableEdgeToEdge` and `WindowInsetsControllerCompat`; Capacitor SystemBars changes icon contrast. `SystemBars.insetsHandling = disable` leaves insets to the app's single WebView listener and CSS safe-area variables. The tracked splash fork restores that same edge-to-edge contract and explicitly shows system bars when the launch overlay is torn down, avoiding a fullscreen first WebView frame. The launch themes retain their blue splash backdrop. On both gesture and three-button navigation, verify status/navigation icon contrast, bottom navigation, cutouts, keyboard input, light/dark/black themes and the one splash on API 24–current supported devices. Debug checks do not exercise R8; verify the signed release APK/AAB separately. Android assets were refreshed before this native-only correction; do not rebuild until an authorized packaging cycle.

For each optimized release, keep the exact `android/app/build/outputs/mapping/release/mapping.txt` with its version code and AAB/APK hash in secure release storage outside the Git checkout. Upload the matching mapping file to Play Console if it is not automatically supplied, and use it for crash deobfuscation. The resource shrinker keep declaration is tracked in `android/app/src/main/res/values/keep.xml`; the existing `**/build/` ignore excludes generated mapping and build outputs from Git. Inspect R8 warnings and the resource shrinker output; do not suppress missing-class errors. The website build and Hosting deployment remain separate and are unaffected by these Android-only changes.

## Website

From the repository root, run npm run build:web when website-only or relevant shared source changes require a new website bundle. This produces dist-group-web/. A build does not update the live site.

Authoritative-repository-only procedure, prohibited within the AI Studio Lab.
Hosting deployment requires explicit current-task authorization in the product
repository. The verified target command is:

    .\node_modules\.bin\firebase.cmd deploy --only hosting:group-web --config firebase.web.json --project finsync-d4d73 --non-interactive

Authoritative-repository-only procedure, prohibited within the AI Studio Lab.
Production rules deployment is separate and also requires explicit current-task
authorization in the product repository:

    .\node_modules\.bin\firebase.cmd deploy --only firestore:rules --config firebase.json --project finsync-d4d73 --non-interactive

## Firebase emulator Java

The installed CLI uses Auth at 127.0.0.1:9099 and Firestore at 127.0.0.1:8085 with an explicit demo-* project. The system PATH may select an unsupported older Java. For an authorized emulator command, set `JAVA_HOME` to `C:\Program Files\Android\Android Studio\jbr`, prepend its bin to PATH for that command process only, and verify `java -version`; the verified JBR is 25.0.4. This is separate from the Microsoft OpenJDK 21 toolchain required by the Android compiler. Never use the production default from `.firebaserc` for automated tests.

## Verification boundaries

- Gradle Sync, local Vite builds, prepared assets, APK generation, physical installation, website Hosting release, and Firestore rules release are different states.
- Do not infer a live website or installed APK changed because shared source or a local bundle changed.
- The exact latest preparation, deployment, and physical results belong in the living handoff. Do not repeat builds or broad verification without a task-specific reason.

## Fresh-machine portability

1. Clone the authoritative private repository into a new directory. Do not copy `.git`, `node_modules`, `dist/`, `dist-group-web/`, Android build outputs, browser profiles, local backups or prepared assets from another checkout.
2. Confirm `node --version` and `npm --version`, then run `npm ci` from the committed `package-lock.json`. Do not upgrade dependencies or regenerate the lockfile as setup. See [REQUIREMENTS.md](REQUIREMENTS.md) for the verified Node/npm pair and optional motion-peer finding.
3. Install Android Studio, Microsoft OpenJDK 21, the required SDK/platform and the repository's Gradle wrapper. Use Java 21 for compilation/toolchain discovery; use the bundled JBR for Android Studio/emulator processes where required, setting `JAVA_HOME` only for that process. Keep signing files, `key.properties`, keystores, mapping files and Play credentials outside the checkout.
4. Confirm the tracked public Firebase client configuration is present. Runtime credentials, service accounts, OAuth secrets, personal databases and machine-local `local.properties` are external prerequisites and must be restored securely only when the relevant operation requires them.
5. Run `npm run lint`, `npm run lint:web`, focused financial regression tests, `npm run build:android:production`, `node scripts/android-assets.mjs verify`, and `npm run build:web`. Inspect native plugin registration, prepared assets, required legal/help routes and runtime artwork before packaging.
6. Build a debug APK only after prepared assets verify. Release APK/AAB signing, mapping retention, Play-generated APK inspection, device installation and physical testing are separate authorized stages. Website Hosting and Firestore releases are separate authorized stages and are never implied by a local build.

The clean-clone portability check must come from a Git clone of the candidate commit, not a filesystem copy. Compare source fingerprints and file inventories, allow APK byte differences caused by timestamps/signing, and report any missing external prerequisite instead of silently copying local state.
