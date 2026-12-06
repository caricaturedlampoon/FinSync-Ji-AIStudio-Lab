# AI Studio Readiness Audit

## Scope and method

Static documentation and targeted repository-structure review only. No tests,
emulators, builds, dependency installation, debugging, Firebase access,
deployment or runtime-source/Rules/test changes were performed. Existing audit
evidence was reused; the completed technical and financial audits were not
repeated.

## Findings

1. The lab checkout is correctly isolated at `80f6f56eda285d5df5081c64f3a2397e776570a0`
   with the AI Studio Lab remote. The authoritative FinSync-Ji-Unified repository
   is a separate reference and was not touched.
2. The product scope is complete only when read across the requirements,
   architecture, lifecycle task and audit evidence: local Android personal
   finance; shared Android/Web Group Expenses; Firebase Auth/Firestore; durable
   offline sync; integer-paise accounting; receipts/revisions; membership,
   invitations, settlements, recovery, historical protection and cleanup.
3. The trusted-group decision is final: the canonical app owns exhaustive
   capture, balance/reconciliation and digest verification; Rules own identity,
   authorization, shape, fencing and immutable binding. The accepted modified-
   client overpayment limitation remains.
4. Phase 001B.3 is not accepted. The 19/19 lifecycle regression did not prove
   member protection capture because it used the cloud-deletion-disabled denial
   branch. The enabled capture harness remains blocked at 0/1 by a null
   evaluation at manifest create after the earlier missing-manifest read fix.
5. The blocker diagnostics are retained accurately: coverage reached state,
   manifest, member-existence and member-field branches; debug probes confirmed
   authentication/editor evaluation; the debug log did not localize the null;
   and a clause-level probe exceeded the Rules ten-local-variable limit. Probes
   were removed. No A–H matrix, legitimate create/denial pair, exact Rules
   headroom or production-consumption claim is established.
6. Public Firebase client configuration, Firebase config and deployment
   commands remain as product reference artifacts. They are not private
   credentials and do not grant production access. The lab `.firebaserc` now
   defaults to `demo-finsync-aistudio`; no `.github` or `.codex` automation
   directory or automatic deployment workflow is present. AI Studio must not
   use the retained production deploy procedures.
7. No tracked private signing keys, service-account files, environment secrets,
   personal databases or APK/AAB artifacts were identified in the targeted
   inventory. Android `google-services.json` and Firebase applet configuration
   are client configuration and must remain treated as public/non-authorizing.

## Essential reading map

Read `AGENTS.md`, `DEVELOPMENT_HANDOFF.md`, `ARCHITECTURE.md`,
`docs/tasks/TASK_001B.md`, and `docs/audits/split-expenses/17-task-001b-phase-001b3-result.md`.
For source orientation, start at `src/main.tsx`, `src/App.tsx`, `web/main.tsx`,
`web/WebApp.tsx`, `src/groupExpenseRepository/`,
`src/services/firebase/authService.ts`, `firebaseEnvironment.ts`,
`memberProtection.ts`, `groupPublication.ts`, `groupSyncBridge.ts`,
`groupRevisionReconciliation.ts`, `outboxWorker.ts`, `removalNoticeService.ts`,
`cloudGroupDeletion.ts`, `src/utils/groupBalanceEngine.ts`, and `firestore.rules`.

## Readiness conclusion

The readiness documentation is reviewed and accepted after the final
corrections. The lab now has a code-level fail-closed safeguard: default and
production-mode runtime resolution is offline, invalid emulator configuration
is offline, and only explicit non-production `demo-*` loopback emulator
configuration can initialize Auth/Firestore. This is static/code-level
verification, not physical preview isolation. Before any AI Studio preview,
confirm Firebase disconnection or explicitly configure isolated emulators. The
next task is to import the experimental repository into Google AI Studio and
authorize independent Phase 001B.3 investigation. Phase 001B.4 and later remain
on hold.
