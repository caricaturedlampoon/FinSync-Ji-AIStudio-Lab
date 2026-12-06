# Task 001A — Focused Recovery Audit Result

## Run identity

- Date: 2026-12-05.
- Harness: [07-task-001a-recovery.audit.ts](07-task-001a-recovery.audit.ts).
- Command: `firebase.cmd emulators:exec --only auth,firestore --project demo-finsync-task001a-recovery --non-interactive "node --import tsx docs/audits/split-expenses/07-task-001a-recovery.audit.ts"`.
- Services: Auth and Firestore only.
- Endpoints: Auth `127.0.0.1:9099`; Firestore `127.0.0.1:8085`.
- Final process result: **PASS**, exit code 0, clean emulator shutdown.
- Production access, application changes, dependency changes, commits, and pushes: none.

## Preconditions

The harness verified the fixture before lifecycle work:

- One synthetic published group, `task001a_recovery_hard_delete`.
- Five member documents: A/B authenticated and active; C/D/E invited-only pending.
- Owner and Bob membership-index documents existed.
- Publication, invitation claim, and member activation used the actual application repository/publication services.

## Recovery and deletion evidence

| Scenario | Status | Evidence |
| --- | --- | --- |
| Last-member guard before removal | PASS | With A and B active, actual `initiateLastMemberCloudClosure` returned `blocked` with the last-active-member reason |
| Revoked membership distinction | PASS | After actual B removal, Bob’s authenticated cloud read returned `permission-denied` |
| Normal terminal tombstone creation | PASS | Actual A-only closure produced terminal/deleted root state before administrative deletion |
| Administrative hard delete | PASS | Installed Firebase CLI emulator administrative recursive deletion removed 15 group descendants, invitation credentials, and the terminal root/tombstone |
| Older published-backup restoration | PASS | Pre-delete backup restored the published group locally after the cloud root was deleted |
| Safe missing-cloud reconciliation/removal | PASS | Actual cloud lookup returned `not_found`; actual owner group-index deletion ran while the stale index existed; local copy was not republished; direct repository purge retained a local tombstone |
| Persistent synchronization-blocked deletion | PASS | Two actual closure attempts remained `blocked` with a stable pending cloud-sync count after the cloud root was gone; no pending operation later succeeded |
| Temporary connectivity distinction | PASS | Actual unreachable Firestore endpoint returned `network_error/unavailable`, distinct from `not_found` |
| Linked personal-ledger preservation | PASS | Actual settlement attribution/link/unlink/removal helpers retained an existing personal transaction and removed generated group postings |

The harness intentionally left membership indexes out of the administrative group-tree deletion so application reconciliation could remove the owner index through the real `deleteDoc` path. No group record was reconstructed or republished.

## Findings

- The focused recovery workload established the repository-level recovery facts, but the subsequent user-action audit confirmed GE-001: the ordinary Android/Web delete path has no local-only recovery action for a previously published group with verified missing cloud records and durable pending synchronization.
- The exact 50-expense fixture remains preserved; it was not repeated.
- The exact-run report is intentionally corrected: its normal terminal cleanup was not administrative root hard-delete evidence, and its temporary pending blocker was not persistent synchronization blocking.
- The focused workload had no expenses; the separate [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md) now establishes supported split-method and settlement diversity without repeating the exact fixture.
- Independent bidirectional financial synchronization is PASS in [09-task-001a-bidirectional-result.md](09-task-001a-bidirectional-result.md); that separate run used independent A/B repositories and contexts.
- Repository purge after confirmed missing cloud remains PASS, while full Android/Web UI-to-purge orchestration is FAIL for the GE-001 state. The normal synchronization guard remains expected behavior.
- Physical Android/web, APK/AAB, and production verification remain NOT RUN.
