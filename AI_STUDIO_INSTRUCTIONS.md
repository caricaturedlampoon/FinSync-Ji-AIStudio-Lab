# FinSync Ji — Google AI Studio Lab Instructions

## Start here

This checkout is the independent FinSync Ji AI Studio Lab. Its purpose is to let
Google AI Studio understand, inspect and later improve the product without
depending on earlier Codex conversations. It is not the authoritative unified
repository and it has no automatic synchronization with that repository.

This document is the AI Studio entry point. Read it first, then read only the
documents needed for the question or authorized task:

1. `AGENTS.md` — permanent product requirements, safety boundaries and the
   distinction between this lab and the authoritative product repository.
2. `DEVELOPMENT_HANDOFF.md` — this lab's current checkpoint, evidence limits and
   exactly one next task.
3. `ARCHITECTURE.md` — implemented Android/Web shape, data boundaries and source map.
4. `docs/tasks/TASK_001B.md` — approved lifecycle contract, schema and phase gates.
5. `docs/audits/split-expenses/17-task-001b-phase-001b3-result.md` — retained
   Phase 001B.3 implementation and verification evidence.
6. `docs/audits/AI_STUDIO_READINESS_AUDIT.md` — the concise readiness audit and
   reading map. Use older audit files only when a referenced finding requires it.

## Product purpose and complete scope

FinSync Ji is an offline-first Indian personal-finance application with a
separate browser Group Expenses workspace. Android owns personal accounts,
debts, transactions, investments, contacts and private financial records in
local IndexedDB/application storage. The website exposes public legal/help and
invitation routes plus authenticated Group Expenses; it does not expose the
personal ledger.

Group Expenses covers Google UID identity, invitations, stable member slots,
Indian mobile formatting without OTP, expenses, all approved split methods,
multiple payers, settlements, overpayment validation, integer-paise accounting,
receipts, revisions, durable outbox delivery, retries, idempotency, offline
recovery, reconciliation, conflict handling, historical attribution, member
protection, removal notices, acknowledgement, terminal closure, cleanup and
no-republication tombstones. Android and Web share the Group Expenses domain
and Firebase/Firestore contract while retaining platform-specific entry points,
authentication integration, storage providers and native functions.

Approved financial behavior also includes the unified contact directory,
group-ledger-only, bank/cash, non-cash and third-party settlement modes,
settlement confirmation/reversal and the documented distinction between a
digest-covered member-slot phone and a registered profile mobile. Do not add
phone mapping, profile synchronization or phonebook synchronization.

## Final architectural and financial decisions

- IndexedDB remains offline-first, with separate personal and group stores.
- Firebase Authentication and Firestore serve authenticated shared groups only.
- The canonical application is authoritative for paise balances, exhaustive
  pagination, capture completeness, reconciliation and digest verification.
- Firebase Rules enforce authentication, active-editor membership, account
  isolation, structural shape, revision fencing, generation binding, atomic
  cross-document binding and committed-record immutability. Rules do not
  independently calculate balances or prove financial completeness.
- The trusted-group model and its accepted modified-client overpayment
  limitation remain. Do not weaken safeguards or invent a second ledger engine.
- Durable outbox, operation IDs, dependencies, receipts, causal ancestry,
  checkpoints, conflict recovery and historical protection remain mandatory.
- Member protection is generation-specific and preserves the removed member's
  own protected history; ordinary financial publication does not write protection history.
- Do not add mandatory head sequences, server cursors, polling, permanent
  listeners, Cloud Functions, paid infrastructure or a duplicate repository.

## Source and platform reading map

- Android/shared shell: `src/main.tsx`, `src/App.tsx`, `android/`, `capacitor.config.ts`.
- Website shell: `web/main.tsx`, `web/WebApp.tsx`, `web/utils/webRoutes.ts`.
- Personal ledger: `src/context/AppContext.tsx`, `src/utils/storageEngine.ts`.
- Shared local domain: `src/groupExpenseRepository/`, `src/hooks/useGroupExpenses.ts`,
  `src/hooks/groupExpenseUiRepository.ts`, `src/utils/groupExpenseEngine.ts`,
  `src/utils/groupBalanceEngine.ts`, `src/utils/groupPassbookSync.ts`.
- Identity/configuration: `src/services/firebase/authService.ts`,
  `firebaseConfig.ts`, `firebaseEnvironment.ts`, `src/services/googleAuthService.ts`.
- Publication/protection: `groupPublication.ts`, `memberProtection.ts`,
  `expenseWire.ts`, `financialRevision.ts`, `firestore.rules`.
- Synchronization/recovery: `outboxWorker.ts`, `groupSyncBridge.ts`,
  `groupRevisionReconciliation.ts`, `manualGroupSync.ts`,
  `removalNoticeService.ts`, `cloudGroupDeletion.ts`,
  `src/groupExpenseRepository/groupDeletion.ts`.

## What is accepted and what is not

Phase 001B.2 implementation and isolated authenticated evidence are owner-accepted
(22/22 scenarios and 3/3 targeted coverage replay). Phase 001B.3 implementation
is present, but capture/finalization is not accepted. The successful 19/19
lifecycle regression did not establish member protection capture: its run used
the expected cloud-deletion-disabled denial branch. No A–H capture result,
successful manifest finalization, exact Rules headroom or production usage is
accepted. Physical Android/Web testing, APK/AAB packaging and production deploy
evidence are also unverified or not run.

## Current blocker: Phase 001B.3

Relevant files are `src/services/firebase/memberProtection.ts`,
`src/services/firebase/groupPublication.ts`, `src/services/firebase/expenseWire.ts`,
`firestore.rules`, and `src/services/firebase/memberProtection.integration.test.ts`.
With `FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED=true`, the authenticated capture
harness first failed at the missing-manifest read (reported at L1411). After a
narrow missing-document read correction, it remains BLOCKED at 0/1 on a null-
evaluation denial at manifest create (reported at L1417), despite verified
manifest data, owner profile, active target member, UID, generation, revisions,
digests and provenance. Compact Rules coverage reached the state, `validManifest`,
member-existence and member-field branches but did not identify the null.

Previous diagnostics were temporary `debug()` probes, which confirmed successful
authentication/editor evaluations; `firestore-debug.log` gave no finer expression
trace; and a clause-level probe exceeded the Rules ten-local-variable limit.
All probes were removed. There is no legitimate create/denial pair or capture
matrix result. Phase 001B.4 and later phases remain on hold.

AI Studio may independently diagnose this blocker and propose the smallest
evidence-supported correction, including a simpler Rules expression, provided
the approved financial, authorization, historical-protection and resource
requirements remain intact. Do not claim a fix without focused evidence.

Gemini may inspect the complete relevant Phase 001B.3 implementation rather
than only the prior hypotheses: capture logic, manifest serialization, staged
publication, finalization, `firestore.rules`, and every referenced helper in
the repository and synchronization layers. It may simplify an expression or
flow when the correction is evidence-supported. Do not add speculative scope,
duplicate engines or redundant tests, and do not weaken any approved invariant.

## Experimental isolation and resource discipline

Work only in this checkout at the AI Studio Lab remote and preserve its
experimental baseline. Never edit, sync, merge, copy into, push to or otherwise
connect changes automatically to `FinSync-Ji-Unified`. Do not access production
data, provision Firebase resources, deploy Rules or Hosting, publish an app,
mutate production Firestore, install builds, or create APK/AAB artifacts.

Tracked Firebase client configuration is public application configuration, not
an authorization credential. It does not grant production access. Never add
service-account keys, tokens, signing material, personal data, local databases,
private environment files or browser profiles. The repository retains deploy
configuration and commands as inert historical/product artifacts; no automatic
deployment workflow is part of this lab.

These are written restrictions, not proof of technical runtime isolation. The
current source retains production configuration, so runtime isolation has not
been established by documentation alone. Before any AI Studio preview, first
establish that the preview is disconnected from Firebase or is explicitly
configured for isolated loopback emulators. Do not connect production Firebase
credentials, provision resources, deploy Rules or Hosting, or access production
data.

The lab runtime now fails closed by code: with no explicit emulator settings,
the Vite preview is offline and does not initialize Firebase; production modes
are rejected in this lab; incomplete or invalid emulator settings remain offline.
Auth and Firestore are connected only after the explicit emulator endpoints are
validated. This is code-level/static isolation evidence, not physical browser
or preview verification.

For an explicitly isolated preview, configure all values process-locally before
starting the preview; do not commit them:

```powershell
$env:VITE_FINSYNC_EMULATOR_PROJECT_ID = 'demo-finsync-aistudio'
$env:VITE_FINSYNC_EMULATOR_AUTH_HOST = '127.0.0.1'
$env:VITE_FINSYNC_EMULATOR_AUTH_PORT = '9099'
$env:VITE_FINSYNC_EMULATOR_FIRESTORE_HOST = '127.0.0.1'
$env:VITE_FINSYNC_EMULATOR_FIRESTORE_PORT = '8085'
$env:VITE_FINSYNC_DEV_PROJECT_ID = 'demo-finsync-aistudio'
$env:VITE_FINSYNC_DEV_APP_ID = '1:123456789:web:aistudio-lab'
$env:VITE_FINSYNC_DEV_API_KEY = 'aistudio-lab-emulator-key'
$env:VITE_FINSYNC_DEV_AUTH_DOMAIN = 'demo-finsync-aistudio.firebaseapp.com'
$env:VITE_FINSYNC_DEV_STORAGE_BUCKET = 'demo-finsync-aistudio.firebasestorage.app'
$env:VITE_FINSYNC_DEV_MESSAGING_SENDER_ID = '123456789'
```

The emulator project must be an isolated `demo-*` project and Auth/Firestore
must use the loopback endpoints above or another explicitly validated loopback
pair. Missing, malformed or unavailable endpoints must leave the app offline;
there is no production fallback. The lab `.firebaserc` also defaults to the
non-production `demo-finsync-aistudio` project. Production deployment commands
remain authoritative-repository-only reference procedures and are prohibited
here.

Use application-first financial verification. Rules protect authorization and
structure; the canonical application must verify receipts, digests, complete
capture, paise reconciliation and durable local persistence. Respect Firestore
Spark-plan limits and prefer zero new recurring reads and zero sync-only writes.

Reuse valid evidence and do not repeat the existing 19/19 workload, 60-operation
workload, full suites, builds, emulators or broad source scans unless a separately
authorized task requires a focused repeat. Any later development phase needs
separate owner authorization. The next task is: import the experimental
repository into Google AI Studio and authorize independent Phase 001B.3
investigation.
