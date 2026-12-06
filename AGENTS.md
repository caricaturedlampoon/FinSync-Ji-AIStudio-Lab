# Permanent development instructions

These instructions apply to Codex, Gemini in Android Studio, and other development agents. The current branch, checkpoint, defects, verification, and next task live in [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md). The implementation map and approved technical policies live in [ARCHITECTURE.md](ARCHITECTURE.md).

## Repository and coordination

- The authoritative repository is the new private `https://github.com/caricaturedlampoon/FinSync-Ji-Unified.git`. This source was imported from candidate commit `625c2e25298806c91c8ed2ddca2e454f914bfb55` in the archived `FinSync-Ji-Unified-Archive` repository. Never edit the archive, older FinSync projects, AI Studio exports, or other legacy directories.
- Before each task, verify the actual working directory, repository root and remote, branch, HEAD, and staged, unstaged, and untracked changes. Read this file and the current handoff, then only relevant architecture sections and historical reports. Confirm the task and authorization scope.
- Preserve work from previous agents. Do not reset, discard, overwrite, or revert unrelated changes. Do not hardcode a changing branch or checkpoint here; update the handoff with actual state.
- Never use destructive Git commands without explicit authorization. Make scoped commits only when authorized, preserve stable refs, and never use an unrestricted force-push. The sole controlled history-replacement exception is an explicitly authorized `--force-with-lease` constrained to the verified expected remote SHA; verify the remote and target branch before synchronization. Do not merge unfinished work into main without explicit authorization.

## Unified workspace and Android Studio agent workflow

- Android Studio may open `android/` for native development, but the complete unified repository is the authoritative development scope for every agent.
- Before work, locate and verify the actual repository root, read `AGENTS.md` and `DEVELOPMENT_HANDOFF.md`, and confirm the authorized task.
- Root-level `AGENTS.md` applies across the unified project, subject to more specific applicable instructions.
- Run Git, npm, TypeScript, web, and Firebase commands from the repository root; run Android-specific Gradle commands from `android/` as appropriate.
- Verify actual scoped read/write permissions before changing files. Explicit directory instructions do not themselves grant sandbox permissions; request narrowly scoped access when required.
- Temporary archives, historical snapshots, legacy checkouts, and generated copies never substitute for the authoritative checkout.
- Preserve previously authorized pending work, distinguish environment failures from application defects, and reuse valid successful verification instead of repeating it unnecessarily.
- Production operations remain subject to explicit owner authorization.

## Permanent development baseline and future development

- Version 1.0.9 is the accepted feature-frozen starting point. Preserve its financial records, migrations, local-first boundaries, native integrations, approved artwork, website routes and documented limitations.
- The fully restored, corrected, documented, and physically verified project snapshot is the authoritative permanent development baseline, called Development Baseline Zero. Future development begins from verified `main`; obtain the actual baseline SHA with `git rev-parse main` rather than relying on a copied or embedded value.
- Original commit `276690efb8a4e7278e295ec19fa9b0d90a32cfa3` and tag `v1.0.9-baseline` remain unchanged historical rollback evidence only. Do not delete, move, or use them as the starting point for new development when verified `main` is available.
- Future work must begin from the latest verified `main` in the new private authoritative repository, never from the archived repository, an old checkout, a pasted conversation, or an untracked/manual copy. Every stable release must record a new reproducible baseline and retain its rollback evidence separately.
- Bug fixes must preserve historical financial records and migration compatibility. Emergency rollback is a separate, explicitly authorized operation; it must not rewrite history or silently discard remote-only work.
- The owner-approved clean-start Group Expenses upgrade is an explicit exception to legacy cloud migration, backfill, and mixed-version compatibility requirements: no legacy cloud migration layer is required for that scope. This does not relax personal-ledger historical compatibility, local backup/restore safety, or unrelated personal-finance records.
- The documentation hierarchy is README.md for orientation and public links, AGENTS.md for permanent operating policy, ARCHITECTURE.md for application design, REQUIREMENTS.md for environment requirements, BUILD.md for build procedures, DEVELOPMENT_HANDOFF.md for the current checkpoint, docs/tasks/ for detailed task specifications, docs/audits/ for findings and verification evidence, and docs/development-history/ for historical evidence. Use references instead of duplicating content across these documents. During fresh-machine setup or environment restoration, read REQUIREMENTS.md before installing or configuring tools. Do not reconstruct unavailable historical roadmaps or legacy repositories.

## Unified product and financial boundaries

- Android and website are targets of one repository and one authoritative shared Group Expenses implementation. React, TypeScript, and Vite supply shared source in src/; Capacitor packages Android. Platform entry points, UI, authentication integration, and native functions may differ where needed. Membership, invitations, expenses, settlements, sync, accounting, contacts, and repository changes require both targets to be considered.
- Keep offline-first IndexedDB storage, with separate personal and group databases. Personal accounts, debts, transactions, and private financial records remain local to Android and inaccessible to the website or shared Firestore workspace. Firebase Authentication, verified Google UID identity, and Firestore support authenticated shared Group Expenses only.
- Preserve the unified contact directory, stable member/contact identities, mandatory Indian mobile format without OTP, integer-paise accounting, canonical financial operations, settlement and overpayment validation, and group isolation.
- Preserve durable outbox delivery, operation IDs, dependencies, retries, idempotency, financial revisions/CAS checks, receipts, causal ancestry, checkpoint reconciliation, conflict recovery, local application of remote records, and approved settlement, lifecycle, backup, and deletion policies. Preserve historical financial records and existing bank/cash, group-ledger-only, non-cash, and third-party settlement behavior.
- Maintain membership authorization and digest integrity. The trusted-group model is approved: the canonical application is authoritative for financial correctness, exhaustive protection capture, completeness, reconciliation and digest verification; Firebase Rules enforce authentication, active-editor membership, account isolation, structural integrity, revision fencing, atomic binding and committed-record immutability. Rules do not independently calculate balances or prove financial completeness. The accepted modified-client overpayment limitation must be reported accurately. Do not add mandatory head sequences, server cursors or paid infrastructure solely for that accepted risk. Never weaken integrity or financial safeguards to make a test pass.
- Preserve the approved distinction between a digest-covered member-slot phone and a registered account's profile mobile. Exact phone discovery may miss a member when those numbers differ and no local contact matches; this is an accepted limitation, not a release blocker. Keep UID-based identity. Do not add profile synchronization, phone mapping, or Firestore reads/listeners/writes for this edge case.
- Use realistic everyday behavior and the smallest evidence-supported correction. Avoid speculative architecture, duplicate business modules, unnecessary dependencies, and broad refactors. See [ARCHITECTURE.md](ARCHITECTURE.md) and [reliable sync architecture](docs/FINSYNC_RELIABLE_SYNC_ARCHITECTURE.md).

## Android target and build policy

- Native project: android/. Shared application source: src/. Vite output: dist/. Packaged assets: android/app/src/main/assets/public/. Package: com.finsync.app.
- Prepare production assets explicitly with npm run build:android:production after relevant shared source changes, then run node scripts/android-assets.mjs verify before APK/AAB packaging. A structural check alone does not establish source freshness.
- Gradle Sync only syncs configuration; ordinary Android Studio Run compiles and installs incrementally; APK/AAB tasks package already prepared assets. Do not make Gradle tasks automatically invoke Vite, npm builds, Capacitor sync, or web asset copying. Existing verifyDebugAssets and verifyReleaseAssets fail with instructions when required assets are missing or stale.
- Track current source, prepared assets, generated APK, and installed APK separately. The user performs final APK/AAB generation, installation, and physical testing unless explicitly authorized otherwise.
- Preserve the working native splash, original wallet artwork and bottom branding, tracked Capacitor splash plugin fork and effective Gradle override, native contact picker, signing configuration, lifecycle integrations, and normalized Gradle workflow. Do not routinely regenerate android/.
- Preserve the tracked native contacts plugin registration and minimum-permission flow. Android uses the original phone-specific single-contact system picker with no `READ_CONTACTS` permission; the selected contact is reviewed in the existing form before any local save. Never route contact import through a generic file picker or synchronize the phonebook to Firebase. Authoritative Privacy Policy and Terms text lives in the root `.txt` files and is rendered by the website; Android links to those public routes.
- Permanent native-plugin policy: every application-owned Capacitor plugin must have tracked Java/Kotlin source, explicit `MainActivity` registration, a declared `@CapacitorPlugin` bridge name and methods, and targeted R8 keep coverage for its class, runtime annotations, and reflection-dependent callbacks. Verify that Capacitor synchronization and a clean Gradle configuration retain the registration and plugin source; never rely on manual copying or broad application-wide keep rules. Apply this policy to debug, optimized release, AAB and Play-generated APK workflows.

## Website target and deployment policy

- Website build: npm run build:web. Output: dist-group-web/. Hosting config: firebase.web.json, target group-web, site https://finsyncji.web.app. Preserve public legal/help pages, invitation routing, and browser Group Expenses workspace.
- Android and website build independently. Shared source edits may require both targets to rebuild, but never assume a source edit updates the live website. Do not build or deploy an unaffected target.
- Production Hosting deployment, only with explicit current-task authorization: .\node_modules\.bin\firebase.cmd deploy --only hosting:group-web --config firebase.web.json --project finsync-d4d73 --non-interactive

## Firebase and resource policy

- Retain approved Spark-plan project finsync-d4d73 and Firestore database (default). Production rules source: firestore.rules. Production rules deployment, only with explicit current-task authorization: .\node_modules\.bin\firebase.cmd deploy --only firestore:rules --config firebase.json --project finsync-d4d73 --non-interactive
- Automated Firebase tests must use an explicit isolated demo-* project and loopback emulators: Auth 127.0.0.1:9099, Firestore 127.0.0.1:8085. Start only required emulators with the existing local Firebase CLI. Never rely on the production default in .firebaserc. Use FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED=true only for tests requiring the approved enabled lifecycle configuration.
- The system PATH may select Java 20, which the installed emulator does not support. Use C:\Program Files\Android\Android Studio\jbr by setting JAVA_HOME and prepending its bin to PATH for that command process only; verify java -version. Do not rediscover or globally change this established solution, and do not install another JDK without authorization.
- Keep Spark use lean: revision-based incremental reconciliation, unchanged-revision financial query skipping, bounded independent membership catch-up, receipt/checkpoint reuse, listener reuse, coalesced requests, and idempotent outbox processing. Avoid periodic polling, permanent listeners without need, unconditional full-roster or financial-history downloads, redundant sync writes, and republishing remote changes. Prefer zero new recurring reads and zero sync-only writes. Justify correctness-related extra operations; distinguish code-path estimates, emulator counts, and measured production use.

## Verification, scope, and authorization

- Reuse valid earlier evidence; run focused regressions for changed behavior. Do not routinely repeat the 60-operation workload, full integration suites, unrelated tests, Gradle sync, asset builds, or APK generation.
- Report source implementation, local tests, isolated emulator verification, mounted application checks, physical Android/web testing, and production deployment as separate states. Use PASS, PARTIAL, FAIL, BLOCKED, and NOT RUN accurately. A mocked test does not establish production serialization or authorization behavior.
- Classify changes as shared source (Android and website), Android-only, website-only, Firebase rules/configuration, or documentation-only. Record which targets need rebuild, deployment, and physical retest; do not rebuild unaffected targets.
- Unless explicitly authorized for the current task, do not deploy, mutate production Firestore, delete groups/outbox/local data, build or install APK/AAB, rebuild assets, upgrade dependencies, change projects, add Cloud Functions, redesign approved architecture, or commit/push/merge/reset/switch branches. Previous one-time authorization is not standing permission. Keep private keys, service accounts, secrets, signing files, and machine-specific configuration out of Git; public Firebase client configuration is not a private credential.

## Mandatory session and handoff protocol

- Begin every session by reading AGENTS.md and DEVELOPMENT_HANDOFF.md, then verify the authorized objective and current repository state.
- Read the active task specification referenced by DEVELOPMENT_HANDOFF.md. Load ARCHITECTURE.md, REQUIREMENTS.md, BUILD.md, audit records, or other documentation only when relevant to the assigned task.
- Perform lightweight repository and environment preflight checks: actual root, remote, branch, HEAD, worktree, and only the tools needed for the task.
- Reuse valid previous verification evidence. Avoid repeated environment establishment, unnecessary tests, excessive log retrieval, and indiscriminate repository scanning.
- Prefer targeted source inspection and focused searches over broad scans. Produce concise reports focused on results, defects, changes, blockers, and outstanding work.
- Maintain detailed task specifications under docs/tasks/; use docs/audits/ for audit findings and evidence rather than embedding task requirements in the handoff.
- During work, preserve approved architecture, financial safeguards, resource limits, and prior pending changes. Document defects without implementing unrelated or unauthorized corrections.
- Do not interpret documented future work, a task specification, or a prior authorization as automatic authorization for a new operation.
- After every task, including a partially completed task, update DEVELOPMENT_HANDOFF.md with the actual checkpoint, evidence, limitations, affected targets, and exactly one NEXT TASK. Replace superseded current entries instead of appending execution logs.
- A short prompt such as “Read AGENTS.md and DEVELOPMENT_HANDOFF.md; resume the referenced task” must be enough to resume safely when no material decision is unresolved.

### Documentation maintenance

- `DEVELOPMENT_HANDOFF.md` is a current-state snapshot, not an append-only journal. Keep it to 100–150 lines, with exactly one authoritative checkpoint and one next-task section.
- Replace superseded statuses instead of appending checkpoints. Summarize verification without duplicating historical evidence; archive significant evidence in `docs/development-history/` when needed.
- Keep permanent policies, architecture, and build procedures in AGENTS.md, ARCHITECTURE.md, and BUILD.md respectively; do not duplicate them in the handoff or elsewhere.
- After every development task, remove superseded handoff information. If the handoff exceeds 150 lines, consolidate it before completing the task unless essential unresolved information requires the extra space.
- Do not routinely read historical archives unless relevant to the authorized task. Keep this policy concise and do not duplicate it in other documents.

#### Task-file lifecycle

- Keep docs/tasks/ limited to active, unfinished, blocked, partial, or awaiting-acceptance tasks.
- Retain a task specification while its work is PARTIAL, BLOCKED, or awaiting owner acceptance.
- After owner-approved closure, consolidate permanent requirements, architectural decisions, defect findings, and verification evidence into their authoritative documents.
- Delete redundant completed task specifications only with owner authorization; archive significant specifications that retain historical or architectural value.
- Remove obsolete task references from DEVELOPMENT_HANDOFF.md after closure.
- Never discard unresolved requirements, unique evidence, or essential project knowledge.

#### Documentation size targets

| Document | Target | Review threshold |
|---|---:|---:|
| AGENTS.md | 100–150 lines | 200 lines |
| DEVELOPMENT_HANDOFF.md | 80–120 lines | 150 lines |
| REQUIREMENTS.md | 150–250 lines | 300 lines |

These are maintenance targets, not reasons to remove essential requirements, financial safeguards, security policies, or task evidence. Keep ARCHITECTURE.md, BUILD.md, task specifications, and audit documents proportionate to purpose. Review line count and information density after documentation changes; consolidate outdated content instead of appending indefinitely.
