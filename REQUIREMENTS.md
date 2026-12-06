# FinSync Ji system requirements and restoration guide

This is the authoritative system-prerequisite reference for the unified FinSync Ji repository. It is written for a clean Windows computer and does not depend on a previous chat, copied `node_modules`, generated output, credentials, or a machine-local checkout. The committed `package-lock.json`, checked-in Gradle Wrapper, repository configuration, and successful fresh-machine evidence are the sources of truth.

## A. Supported development environment

- **Verified host:** Windows desktop. The repository contains Windows-specific Android Studio, Gradle, Firebase emulator, and PowerShell workflows. A Linux/macOS minimum is not established by repository evidence.
- **Recommended terminal:** PowerShell. Bash-compatible commands may work for frontend scripts, but the documented Android and Firebase examples use PowerShell and `.bat`/`.cmd` wrappers.
- **Filesystem:** keep the clone in a user-writable development directory, for example `C:\Users\<user>\Documents\FinSync Ji Unified`; do not put the checkout under `Program Files` or copy it from another machine. Android Studio and SDK installation directories may require administrator approval.
- **Connectivity:** internet access is required to clone the private repository and restore npm, Gradle, Android SDK, and Firebase CLI artifacts. Local static checks and isolated emulators do not require production Firebase access.
- **Hardware/storage:** no repository-verified minimum CPU, RAM, device, or disk size exists. As a planning estimate, reserve roughly 20–30 GB for Android Studio, SDK platforms/build tools, Gradle caches, npm dependencies, and generated outputs; this is an estimate, not a release requirement.
- **Targets:** Android and website share one repository and selected source modules but have separate generated outputs. Personal finance data remains Android-local; browser Firebase access is for Group Expenses only.

## A1. Preferred Android Studio + Codex workflow

- **Primary IDE:** Android Studio, with the native project opened from `android/`.
- **Preferred coding agent:** OpenAI Codex integrated into Android Studio.
- **Agent workspace:** the complete unified repository, including `android/`, `src/`, `web/`, `docs/`, `scripts/`, and root configuration.
- **Command locations:** run root Git/npm/TypeScript/web/Firebase commands from the repository root; run Gradle commands from `android/` as appropriate.
- **Planning and review:** owner-controlled planning and review remain separate from implementation and environment verification.
- **Fallback execution:** Codex CLI, standalone Codex, or an owner-operated local terminal may be used when integrated execution is blocked.

### Workspace and permission checks

1. From the active terminal, identify the root containing `AGENTS.md`, `DEVELOPMENT_HANDOFF.md`, `package.json`, and `android/`; verify it with `git rev-parse --show-toplevel`.
2. Confirm the remote, branch, HEAD, `origin/main`, baseline tag, and staged/unstaged/untracked state before work. Do not switch branches or discard changes.
3. Verify that the agent can read the root instructions, shared `src/`, website `web/`, Android project, and relevant audit documents.
4. Verify scoped write access with a uniquely named harmless temporary file in each required scope, then remove it and confirm removal. Do not use a probe to modify application files.
5. A requested directory or IDE project location does not automatically expand sandbox permissions. If the complete repository is not writable, request scoped access to the missing repository path.
6. If Git reports an ownership restriction, use a per-command `-c safe.directory=<verified-repository-root>` override only; do not change global Git configuration or add wildcard exceptions.
7. Treat temporary archives and legacy checkouts as evidence only. Never execute or copy their harnesses as a substitute for the authoritative checkout.

### Execution diagnostics and readiness

- Distinguish agent/sandbox failures from host or application failures. Record the exact command, directory, exit code, and error before classifying a blocker.
- Minimal Node account-lookup diagnostic: `node -e "require('node:os').userInfo(); console.log('PASS')"`. Do not print the returned account object. A failure is not proof of memory exhaustion; compare with owner-operated terminal execution before changing Node or application code.
- If integrated PowerShell blocks `npm.ps1` by execution policy, use the bundled `npm.cmd` and record that shell limitation; do not change the machine policy as part of environment verification.
- Android compilation uses the verified Java 21 toolchain. Firebase Auth/Firestore emulators use Android Studio’s bundled JBR process-locally when required by the installed emulator.
- Emulator checks must use an explicit isolated `demo-*` project, only Auth/Firestore as needed, and loopback `127.0.0.1:9099` / `127.0.0.1:8085`. Never use the production default project.
- Minimal readiness evidence is sufficient for initialization: start the selected emulators, run a trivial command or readiness check, confirm loopback binding, and shut them down cleanly. Do not run the full financial workload during setup.

The canonical environment verification checklist is section L. Use it after these workflow-specific diagnostics and record any exception in DEVELOPMENT_HANDOFF.md.

## B. System-level prerequisites

| Component | Minimum required version | Verified working version | Mandatory or optional | Installation method | Verification command | Purpose |
|---|---|---|---|---|---|---|
| Git | Not established; use a current Git for Windows | Installed and used for the verified clone; exact version not recorded | Mandatory | [Git for Windows](https://git-scm.com/download/win) | `git --version` | Clone, inspect, and preserve repository history |
| GitHub CLI | Not established | Not required/detected | Optional convenience | [GitHub CLI](https://cli.github.com/) or browser/Git Credential Manager | `gh --version` | Optional repository/auth convenience; not used by builds |
| Node.js | Not established independently of the lockfile | **24.22.3** | Mandatory | [Node.js downloads](https://nodejs.org/en/download) | `node --version` | Frontend scripts, tests, asset preparation, and Firebase CLI package |
| npm | Bundled with Node.js; minimum not established | **11.19.1** | Mandatory | Comes with Node.js; do not install a separate global copy | `npm --version` | Exact dependency restoration with `npm ci` |
| Android Studio | Required for Android project/UI workflows; minimum not established | Installed; bundled JBR **25.0.4** verified | Mandatory for Android; optional for web-only work | [Android Studio](https://developer.android.com/studio) | Android Studio About dialog; `java -version` from its `jbr\bin` | Android project, SDK Manager, emulator, and Gradle JVM configuration |
| Microsoft OpenJDK 21 | Java 21 toolchain required by the checked-in Android configuration | **21.0.13.103** | Mandatory for Android compilation | [Microsoft OpenJDK downloads](https://learn.microsoft.com/en-us/java/openjdk/download) | `java -version`; `javac -version` | Java source/target and Kotlin JVM 21 compilation |
| Android Studio bundled JBR | Required for the verified emulator workflow; it is not the Java 21 compiler toolchain | **25.0.4** | Required for Android Studio/emulator workflow; not a replacement for JDK 21 | Included with Android Studio | `& "$env:ANDROID_STUDIO\jbr\bin\java.exe" -version` | Android Studio runtime and Firebase emulator process |
| Android SDK | Project requires the SDK with platform 36; additional platforms are optional | SDK root with platforms 33–37.0 and build tools 33.0.1–36.0.0 | Mandatory for Android; extra platforms optional | Android Studio SDK Manager | `Get-ChildItem "$env:ANDROID_SDK_ROOT\platforms"` | Android compilation and packaging |
| Android SDK Platform Tools | Minimum not separately established | ADB **37.0.1** | Mandatory for device/ADB verification; not needed for web-only work | SDK Manager | `& "$env:ANDROID_SDK_ROOT\platform-tools\adb.exe" version` | Device discovery, install, and log access |
| Android SDK Build Tools | The repository does not pin `buildToolsVersion`; an AGP-compatible installed version is required | **33.0.1, 34.0.0, 35.0.0, 36.0.0** installed | Mandatory for Android; the other installed versions are optional | SDK Manager | `Get-ChildItem "$env:ANDROID_SDK_ROOT\build-tools"` | Resource processing and APK/AAB packaging |
| Android SDK Command-line Tools | Minimum not established | `sdkmanager.bat` was not discoverable under the current `cmdline-tools` tree | Recommended for headless setup; Android Studio SDK Manager is sufficient for the verified desktop workflow | SDK Manager | `Get-ChildItem "$env:ANDROID_SDK_ROOT\cmdline-tools" -Recurse -Filter sdkmanager.bat` | Scriptable SDK installation |
| Project-required Android platform | **android-36** is selected by `compileSdkVersion` and `targetSdkVersion` | **android-36** installed | Mandatory | SDK Manager | `Test-Path "$env:ANDROID_SDK_ROOT\platforms\android-36"` | Compile and target API availability |
| Additional Android platforms | Minimum not established | **android-33, android-34, android-35, android-37.0** installed | Optional; retain only when another authorized workflow needs them | SDK Manager | `Get-ChildItem "$env:ANDROID_SDK_ROOT\platforms" -Directory` | Compatibility or device testing outside the project target |
| Android Emulator | Minimum not established | Emulator **37.2.12.0** installed; no AVD was detected | Optional runtime test tool | Android Studio Device Manager/SDK Manager | `emulator.exe -version`; `emulator.exe -list-avds` | Local Android runtime testing |
| Firebase CLI | Use the repository-managed version | **15.37.0** in `package-lock.json` | Mandatory only for emulator/deploy workflows; not needed for static web/Android compilation | Restored by `npm ci`; do not require a global install | `& .\node_modules\.bin\firebase.cmd --version` | Loopback emulators and explicitly authorized Firebase operations |
| Chrome or Edge | Not established | Browser smoke evidence exists, but browser automation is not part of this task | Optional testing tool | Existing browser | `Get-Command chrome,msedge` | Local browser smoke only |

The project-required SDK evidence is platform `android-36`; the other installed platforms and extra build-tool versions are verified inventory, not mandatory clean-machine requirements. Do not remove SDK components from an existing machine during restoration without confirming the Android Studio/Gradle requirements.

## C. Java, JDK, JVM, and Gradle compatibility

The Android configuration explicitly compiles Java and Kotlin for 21:

- Java source and target compatibility: **Java 21**.
- Kotlin JVM target: **JVM 21**.
- Android Gradle Plugin: **8.13.0**.
- Kotlin Gradle plugin: **2.2.20**.
- Google services Gradle plugin: **4.4.4**.
- Checked-in Gradle Wrapper: **8.14.5** from `android/gradle/wrapper/gradle-wrapper.properties`.

The fresh-machine restoration initially exposed the important distinction between a Gradle runtime JVM and a requested compilation toolchain. Android Studio’s JBR **25.0.4** is newer, but it does not by itself satisfy Gradle’s request for a Java 21 toolchain. Installing Microsoft OpenJDK **21.0.13.103** and making it discoverable restored the Java 21 toolchain; the authorized debug Android build then completed successfully. A newer JBR must not be treated as proof that `javac` 21 is available.

Use process-local configuration when invoking the compiler/Gradle from PowerShell:

```powershell
$env:JAVA_HOME = 'C:\Program Files\Microsoft\jdk-21.0.13.103-hotspot'
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
java -version
javac -version
cd android
.\gradlew.bat --version
```

Android Studio may use its bundled JBR as its IDE/Gradle JVM, but the Java 21 toolchain must remain installed and discoverable for compilation. For Firebase Auth/Firestore emulators, use the verified Android Studio JBR **25.0.4** process-locally because the older Java selected by the system PATH was not supported by the installed emulator:

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:Path = "$env:JAVA_HOME\bin;$env:Path"
java -version
cd <repo-root>
.\node_modules\.bin\firebase.cmd emulators:exec --project demo-finsync-isolated "npm run test:repo"
```

The exact emulator test command and required environment are defined by the existing scripts; never point automated tests at the production `.firebaserc` project. Do not globally replace Java or add a second untracked Gradle installation.

## D. Repository-managed dependencies

Restore JavaScript dependencies only from the committed lockfile:

```powershell
cd <repo-root>
npm ci
```

The lockfile is `lockfileVersion: 3`; it is authoritative. Do not copy `node_modules`, use pnpm for this repository, install global copies of project tools, or regenerate the lockfile during onboarding.

Key resolved versions in the committed lockfile include:

- React **18.3.1** and React DOM **18.3.1**.
- TypeScript **5.9.3**.
- Vite **6.4.6** and `@vitejs/plugin-react` **4.7.0**.
- Capacitor core, Android, and CLI **8.6.3**.
- Firebase web SDK **11.10.0**; declared project range is `^11.2.0`.
- Firebase CLI **15.37.0**.
- Motion **11.18.2**; the application imports `motion/react` in shared UI components.
- The seven detected Capacitor plugins: App **8.1.2**, Filesystem **8.1.6**, Haptics **8.0.2**, Keyboard **8.0.6**, Local Notifications **8.3.1**, Share **8.0.3**, and Splash Screen **8.0.2**.

The root manifest also manages the test/build dependencies (`tsx`, Node’s test runner, `fake-indexeddb`, esbuild, Tailwind, PWA tooling, and the remaining application packages). Use `npm run` scripts rather than separately installing those tools.

### Optional motion peer finding

The lockfile records `@emotion/is-prop-valid` as an **optional peer** of both `motion` and `framer-motion`; it contains peer metadata but no package node for that dependency. Exact `npm ci` therefore omitted it under the observed configuration. This is not a lockfile corruption finding, and the lockfile was not changed.

The root cause was the combination of Motion’s guarded CommonJS `require("@emotion/is-prop-valid")` path and npm’s correct omission of an optional peer that had no direct manifest entry. The application imports `motion/react` in three shared UI components, so the peer is required for reliable Vite dependency discovery/development serving even though Motion has a fallback and production bundling can complete without it. The error named a generated Android asset because that was the served consumer bundle; Vite’s configured root remains the repository and no Vite source-root scan of `android/` was established. The minimal permanent correction is the direct exact dependency `@emotion/is-prop-valid@1.4.0`, with only its `@emotion/memoize@0.9.0` transitive lock entry added. No Vite configuration change is necessary. A clean computer using the corrected lockfile restores the package with `npm ci`; the previous no-save installation remains historical only.

## E. Android development requirements

- Android project: `android/`; open this directory in Android Studio.
- Application ID: `com.finsync.app`; app name: `FinSync Ji`.
- `minSdkVersion`: **24**; `compileSdkVersion`: **36**; `targetSdkVersion`: **36**.
- Web assets are prepared into `dist/` and copied/verified under `android/app/src/main/assets/public/` by the checked-in script.
- Run `npm run build:android:production` and then `node scripts/android-assets.mjs verify` only for an authorized preparation cycle. Gradle does not run Vite/npm/copy steps automatically.
- `local.properties` is machine-local and may contain `sdk.dir`; it is not a source requirement and must not be committed. Prefer `ANDROID_SDK_ROOT`/`ANDROID_HOME` for process-local tooling configuration.
- ADB/device checks are separate from compilation. The verified restoration had no AVD and no connected physical device; this is a testing limitation, not a build failure.
- Debug builds do not establish release signing, R8, Play-generated APK equivalence, installation, or physical acceptance. Release signing files and `key.properties` are external.

### Registering a new development computer's debug certificate

Each development computer has its own user-scoped Android debug keystore. This procedure is for the Android app `com.finsync.app` in Firebase project `finsync-d4d73`; it does not touch production signing or Google Play configuration.

1. From `android/`, configure Microsoft OpenJDK 21 process-locally and run `.\gradlew.bat signingReport`. Record the `debug` variant's `Store`, SHA-1, and SHA-256. The expected default store is `%USERPROFILE%\.android\debug.keystore`; the repository's `android/app/build.gradle` also accepts a checkout-local `debug.keystore` when explicitly present.
2. Confirm the Firebase Android app ID from `android/app/google-services.json`, then list existing registrations:

   ```powershell
   .\node_modules\.bin\firebase.cmd apps:android:sha:list <ANDROID_APP_ID> --project finsync-d4d73 --json
   ```

3. Add only missing fingerprints, without deleting existing certificates:

   ```powershell
   .\node_modules\.bin\firebase.cmd apps:android:sha:create <ANDROID_APP_ID> <SHA1_WITHOUT_COLONS> --project finsync-d4d73 --json
   .\node_modules\.bin\firebase.cmd apps:android:sha:create <ANDROID_APP_ID> <SHA256_WITHOUT_COLONS> --project finsync-d4d73 --json
   ```

4. Download the refreshed client configuration and inspect it before replacing the tracked file:

   ```powershell
   .\node_modules\.bin\firebase.cmd apps:sdkconfig ANDROID <ANDROID_APP_ID> --project finsync-d4d73
   ```

   Save the returned `google-services.json` as `android/app/google-services.json`. Verify `project_id`, `mobilesdk_app_id`, `package_name`, the new SHA-1 OAuth client, and all previously retained OAuth clients. Do not alter `applicationId`, release signing, Firestore rules, or production App Links fingerprints.
5. In Android Studio, open `android/`, allow Gradle Sync to complete, select the `debug` build variant, and use **Build → Clean Project**, then **Build → Rebuild Project**. Run the app on a physical device or authorized emulator and verify Google Sign-In. A local configuration update is not proof that authentication is fixed.
6. Retired debug fingerprints may be removed only after successful physical Google Sign-In, conclusive certificate identification, and explicit owner confirmation. Preserve production/release fingerprints and the Play App Signing certificate.

## F. Web development requirements

- Shared application source is under `src/`; the browser target has its entry/configuration under `web/` and `vite.web.config.ts`.
- `npm run dev:web` starts the web development server. `npm run build:web` writes `dist-group-web/`.
- The browser target requires the Node/npm environment and restored lockfile dependencies, but not Android Studio, an Android device, or production Firebase credentials for local static checks.
- Browser Firebase configuration is public client configuration guarded by the repository’s verified-environment checks. The website does not expose the Android-local personal ledger.
- A local bundle, preview, or build does not deploy Hosting. Production Hosting is an explicitly authorized operation.

## G. Firebase requirements

- Approved Spark-plan project: **`finsync-d4d73`**; default Firestore database: **`(default)`**.
- Hosting target: `group-web`, site `finsyncji`, public output `dist-group-web/`, configured by `firebase.web.json`.
- Repository-managed Firebase CLI: **15.37.0**. Use `.\node_modules\.bin\firebase.cmd` after `npm ci`; a global Firebase CLI is unnecessary.
- Local emulator endpoints: Auth **127.0.0.1:9099**, Firestore **127.0.0.1:8085**. The emulator UI is disabled in `firebase.json`.
- Automated integration tests must use an explicit isolated `demo-*` project, currently `demo-finsync-isolated`, and loopback emulator variables. They must not use the production default project.
- Isolated emulator tests require the repository-managed CLI, the explicit `demo-*` project name, loopback Auth/Firestore endpoints, and the correct emulator Java runtime; they do **not** require authenticated production Firebase credentials or access to `finsync-d4d73`. Firebase/Google Cloud authentication is required for production inspection/deployment, and GitHub authentication is required separately for the private clone.

## H. Environment variables and machine-local configuration

| Setting | Purpose | Required? | Scope and format | Verification |
|---|---|---|---|---|
| `JAVA_HOME` | Select a JDK for one command process | Mandatory when the intended JDK is not already selected | Process-local Windows path; JDK 21 for compilation, Android Studio JBR for emulator workflow | `java -version`; `javac -version` |
| `ANDROID_SDK_ROOT` | Point tools at the Android SDK | Mandatory for portable headless commands; Android Studio can store the SDK location itself | Process-local path such as `%LOCALAPPDATA%\Android\Sdk` | `Test-Path "$env:ANDROID_SDK_ROOT\platform-tools\adb.exe"` |
| `ANDROID_HOME` | Legacy SDK variable used by some tools | Optional compatibility alias; keep equal to `ANDROID_SDK_ROOT` if used | Process-local SDK path | `Write-Output $env:ANDROID_HOME` |
| `Path` | Expose Node, JDK, SDK platform tools, and selected CLI binaries | Required for shell commands | Prepend only the intended process-local `bin` directories | `Get-Command node,npm,java,adb` |
| `local.properties` | Android Studio’s local SDK path and other machine settings | Optional; generated/local only | `android/local.properties`; never commit | `Test-Path android/local.properties` |
| `GCLOUD_PROJECT`, `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST` | Isolate Firebase tests | Mandatory for emulator integration tests | `demo-finsync-isolated`, `127.0.0.1:8085`, `127.0.0.1:9099` | `Get-ChildItem Env:GCLOUD_PROJECT,Env:FIRESTORE_EMULATOR_HOST,Env:FIREBASE_AUTH_EMULATOR_HOST` |
| `FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED` | Enables only the approved lifecycle emulator test variant | Optional and test-specific | Set to `true` only for tests that require it | Inspect the invoking test command |

Do not commit secrets, signing settings, service accounts, personal databases, browser profiles, generated outputs, or machine-specific SDK/JDK paths.

## I. Credentials and external prerequisites

The repository alone cannot restore:

- GitHub access to the private authoritative repository; authenticate with the organization-approved Git Credential Manager/browser/PAT method.
- Firebase/Google Cloud identity for authorized emulation or production inspection/deployment.
- Android signing keystore, `key.properties`, release passwords, Play Console access, and release mapping-file storage.
- Any administrative approval needed to install Android Studio, SDK packages, or system-wide JDKs.

Ordinary source inspection, `npm ci`, static checks, local web builds, Android asset preparation, and isolated emulator tests must remain possible without production signing or production Firebase credentials. Never place credential values in this document or Git.

## J. Fresh-computer restoration procedure

1. Install Git, Node.js 24.22.3 or the current approved Node release, Android Studio, Microsoft OpenJDK 21, and the Android SDK components in section B. Install GitHub CLI only if desired.
2. Verify `git --version`, `node --version`, `npm --version`, `java -version`, and `javac -version`. Confirm the SDK platforms/build tools and ADB.
3. Authenticate to GitHub, then clone the authoritative repository into a user-writable directory:

   ```powershell
   git clone https://github.com/caricaturedlampoon/FinSync-Ji-Unified.git "FinSync Ji Unified"
   Set-Location -LiteralPath "FinSync Ji Unified"
   ```

4. Verify `git remote -v`, `git branch --show-current`, `git rev-parse HEAD`, `git status --short --branch`, and that the intended branch is `main`. Do not switch branches or discard existing work.
5. Read `AGENTS.md`, `DEVELOPMENT_HANDOFF.md`, `REQUIREMENTS.md`, `ARCHITECTURE.md`, and `BUILD.md` before changing anything.
6. Restore dependencies with `npm ci`. If npm is missing, repair the Node.js installation; do not substitute pnpm or a no-save manual peer installation.
7. Configure JDK 21 process-locally and verify `javac -version`; configure Android Studio’s JBR process-locally for Firebase emulator commands as described in section C.
8. Set `ANDROID_SDK_ROOT`/`ANDROID_HOME` if shell tooling needs them, then open `android/` in Android Studio and allow the checked-in wrapper to resolve Gradle **8.14.5**.
9. Run only the authorized checks appropriate to the task: `npm run lint`, `npm run lint:web`, `npm run test:web`, `npm run test:repo`, and any explicitly authorized isolated emulator test.
10. When authorized, run `npm run build:web`; for Android asset preparation, run `npm run build:android:production` followed by `node scripts/android-assets.mjs verify`.
11. Inspect Android Studio/Gradle configuration. Build, install, release-sign, and physically test Android only when separately authorized. Hosting and Firestore deployment are separate authorized operations.
12. Before handoff, recheck repository integrity and update `DEVELOPMENT_HANDOFF.md` with the actual branch, HEAD, verification state, limitations, and exactly one next task.

Recurring build/deployment detail belongs in [BUILD.md](BUILD.md), not duplicated here.

## K. Known environment issues and verified solutions

| Issue | Status | Permanent guidance |
|---|---|---|
| npm was initially unavailable on the fresh machine | Resolved by restoring Node.js; npm 11.19.1 is now verified | Install Node.js, use its bundled npm, then use `npm ci` |
| npm/pnpm dependency-tree incompatibility | Observed during restoration | Use npm and the committed lockfile; do not make pnpm a prerequisite |
| Node runner compatibility concerns | No permanent compatibility shim established | Use the verified Node 24.22.3 runtime and repository scripts; investigate any new failure before changing dependencies |
| Windows filesystem/profile permissions | Environment-dependent | Keep the checkout user-writable; ensure `USERPROFILE`/Android user directories are valid before ADB or emulator commands |
| Java 21 toolchain discovery failure | Resolved for the verified Android build by installing Microsoft OpenJDK 21.0.13.103 and making it discoverable | Keep JDK 21 installed for compilation; do not rely on JBR 25 alone |
| Gradle runtime JDK versus compilation JDK | Resolved by treating them separately | Android Studio/JBR may run IDE/emulator workflows; Java 21 must satisfy compilation/toolchain discovery |
| Git line endings/generated Gradle files | The two generated Gradle files initially reported modified even though their blobs matched `HEAD`; an authorized elevated `git update-index --refresh` cleared both entries without content changes | Keep the repository’s Git line-ending policy consistent; if this recurs, inspect index/stat metadata before considering any content operation |
| Optional motion peer | Resolved | Direct exact `@emotion/is-prop-valid@1.4.0` is now in `package.json` and `package-lock.json`; clean `npm ci`, Vite startup/module resolution, lint, web tests, and affected production builds passed |

## L. Environment verification checklist

- [ ] `node --version` is 24.22.3 and `npm --version` is 11.19.1 (or a separately approved compatible pair).
- [ ] `javac -version` reports Java 21 and `java -version` is verified for the selected process.
- [ ] Android SDK platforms/build tools and ADB are present; `adb devices` runs with a valid Android user directory.
- [ ] `git status --short --branch` is understood and the remote/branch/HEAD are correct.
- [ ] `npm ci` completes from the committed lockfile with no manifest or lockfile edits.
- [ ] `npm run lint`, `npm run lint:web`, and the focused tests pass when authorized.
- [ ] `npm run build:web` passes when web output is in scope.
- [ ] Android assets are prepared and verified only when authorized; Gradle/installation/release readiness remain separate.
- [ ] Firebase emulator readiness is checked with JBR 25.0.4, loopback ports, and an isolated demo project.
- [ ] Release readiness additionally has separately secured signing, mapping, Play, and physical-device evidence.

## M. Maintenance policy

Keep this file authoritative for machine prerequisites, verified compatible versions, Java/Gradle and Android SDK requirements, Node/Firebase/Capacitor tooling, external credentials, and clean-computer restoration. Update it when an approved change affects any of those areas. Do not record temporary session progress here; record current status and the next authorized task in [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md).
