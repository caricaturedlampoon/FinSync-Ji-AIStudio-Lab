# Lifecycle, Recovery, and Deletion Audit

## Exact-run classification correction

The exact fixture run established normal publication, invitation claim, zero-balance last-member closure, a temporary pending-outbox blocker, durable journal retry, local tombstone restore, and lease-fenced terminal cleanup. It did not establish administrative root hard-deletion, persistent synchronization blocking, or real missing-cloud recovery. Those exact-run classifications are corrected to PARTIAL or NOT EVIDENCED in [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md).

## Focused recovery audit

Harness: [07-task-001a-recovery.audit.ts](07-task-001a-recovery.audit.ts).

Run command:

```text
firebase.cmd emulators:exec --only auth,firestore --project demo-finsync-task001a-recovery --non-interactive "node --import tsx docs/audits/split-expenses/07-task-001a-recovery.audit.ts"
```

Result: **PASS**, exit code 0, clean shutdown; Auth and Firestore were loopback-only at `127.0.0.1:9099` and `127.0.0.1:8085`.

The focused run verified:

- Five-member published synthetic group: A/B authenticated, C/D/E invited-only, with owner and Bob membership indexes present before deletion.
- Actual application publication, invitation claim, member removal, last-member guard, and normal terminal tombstone creation.
- Emulator administrative recursive deletion of the synthetic group tree: 15 descendant documents were deleted, the terminal root/tombstone was deleted, and user indexes were intentionally left for application cleanup.
- An older backup containing the previously published group restored locally after hard deletion. Actual cloud lookup returned `not_found`; actual `deleteDoc` removed the stale owner index; the group was not republished.
- Revoked membership was distinguished from missing cloud data: Bob received actual `permission-denied` before hard deletion, while the owner received `not_found` after it.
- Temporary connectivity was distinguished from missing data using an actual unreachable Firestore endpoint, classified as `network_error/unavailable`.
- Repeated closure attempts remained blocked with a stable pending local cloud-sync count after the cloud root was gone; no republication was attempted.
- Local repository purge after confirmed missing cloud retained a local tombstone.
- Actual group-settlement ledger integration preserved an existing personal transaction when unlinked and removed generated group postings through the application helpers.

## User-action audit disposition

The focused source trace and 19-test integration run are recorded in [08-task-001a-user-purge-path-result.md](08-task-001a-user-purge-path-result.md). Android uses the shared GroupDetailView/DeleteGroupModal; Web uses its own inline GroupDetailView confirmation. Both use the shared useGroupExpenses, repository, reconciliation, and deletion orchestration.

**GE-001 — CONFIRMED DEFECT:** after real cloud hard-deletion and `not_found` reconciliation, a durable pending cloud operation keeps the published local group ineligible for normal closure. The ordinary dialog has no local-only purge action, and the only permanent-purge API rejects groups that were ever published. Direct repository purge works in the focused harness, but it is not reachable through the ordinary user path. The normal sync guard remains expected behavior; the missing recovery route is the defect.

## Remaining gaps

- Financial diversity is now PASS in [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md). The recovery workload itself remains expense-free; the separate diversity run covers supported split methods, settlement variants, and personal-ledger boundaries.
- Independent bidirectional financial synchronization is now PASS for the focused [09-task-001a-bidirectional-result.md](09-task-001a-bidirectional-result.md) workload; that run used distinct authenticated A/B contexts and IndexedDB repositories and did not replace the exact 50-expense fixture.
- Mounted Android UI and authenticated browser runtime were not executed. Source tracing establishes the shared path, not mounted-rendering behavior.
- No production, physical Android, browser, APK/AAB, or deployment claim is made.
