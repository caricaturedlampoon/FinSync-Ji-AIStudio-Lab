# Task 001A — Independent Bidirectional Synchronization Audit Result

## Run identity

- Date: 2026-12-05.
- Harness: [09-task-001a-bidirectional.audit.ts](09-task-001a-bidirectional.audit.ts).
- Command: firebase.cmd emulators:exec --only auth,firestore --project demo-finsync-task001a-bidirectional --non-interactive "node --import tsx docs/audits/split-expenses/09-task-001a-bidirectional.audit.ts".
- Services: Firebase Auth and Firestore emulators only.
- Endpoints: Auth 127.0.0.1:9099; Firestore 127.0.0.1:8085.
- Final process result: **PASS**, exit code 0, clean emulator shutdown.
- Production access, application corrections, dependency changes, commits, and pushes: none.

This focused run complements, and does not replace, the preserved exact 50-expense fixture in [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md).

## Independent fixture and canonical paths

The harness verified before financial mutation:

- two published groups: task001a_bidirectional_main and task001a_bidirectional_control;
- five members A/B/C/D/E in both groups;
- authenticated members A and B only;
- invited-only members C/D/E;
- distinct Firebase application/Auth contexts and distinct IndexedDB repositories:
  - A: task001a-bidirectional-A-a4266c279754;
  - B: task001a-bidirectional-B-a4266c279754;
- distinct authenticated UIDs for A and B.

Membership publication and invitation claiming used the application invitation/publication services. Financial writes used repository expense create/update/delete operations. Outbound delivery used the canonical outbox worker and publication services; inbound state used canonical manual synchronization/reconciliation. No actor switching inside one repository, manual document hydration, or direct repository-only convergence shortcut was used.

## Bidirectional workload

| Scenario | Status | Observed evidence |
| --- | --- | --- |
| A-originated financial create | PASS | A created shared_expense, then B reconciled it |
| B-originated financial create | PASS | B created b_created; A reconciled it |
| A-originated edit | PASS | A edited a_created; B reconciled the new head |
| B-originated edit | PASS | B edited b_created; A reconciled the new head |
| A-originated delete | PASS | A deleted a_created; B converged on the tombstone |
| B-originated delete | PASS | B deleted b_created; A converged on the tombstone |
| Concurrent mutation and revision conflict | PASS | A won the shared-expense race; B received a stale-head rejection with error "The expense or settlement cloud head changed or is deleted." |
| Conflict recovery/retry | PASS | B reconciled the server head, created a fresh update, and published it successfully; the rejected outbox was cleared |
| Offline A operation and reconnect | PASS | A operation held against an unreachable loopback endpoint, then retried against the emulator |
| Offline B operation and reconnect | PASS | B operation held against an unreachable loopback endpoint, then retried against the emulator |
| Duplicate delivery/idempotency | PASS | Replayed the same acknowledged operation; financial revision remained unchanged |
| Group isolation | PASS | A’s control-group expense was visible in the control group only; it did not enter main-group summaries |

The offline condition used separate authenticated Firestore contexts pointed at unreachable loopback port 6553; the cloud-backed phases used only the isolated emulator. This establishes the outbox/reconnect behavior without claiming that an SDK network toggle alone prevented a direct publication call.

## Independent convergence and accounting

The final main-group state was independently read from A’s repository, B’s repository, and Firestore:

- transaction records: 5 total, 3 active and 2 deleted;
- committed financial revision: 11;
- receipts: 11;
- receipt revisions were contiguous and payload hashes matched the committed operations;
- A and B checkpoints: 11;
- A and B pending outbox count: 0;
- A and B failed/rejected outbox count: 0;
- A and B unresolved conflict count: 0;
- final outbox state: published/synchronized for both clients;
- independently recomputed balances in integer paise:

    A = +5,860
    B = +860
    C = -2,240
    D = -2,240
    E = -2,240
    group invariant = 0 paise

The control-group record remained isolated from the main group. No personal-ledger records were accessed or mutated by the shared-group synchronization workload; preservation of linked personal-ledger records remains supported by the focused recovery evidence in [07-task-001a-recovery-result.md](07-task-001a-recovery-result.md).

## Findings

- **Independent bidirectional financial synchronization: PASS** for this focused workload. Both authenticated clients originated creates, edits, deletes, offline operations, and retries from independent repositories and converged through canonical services.
- **Revision conflict handling: PASS.** The stale actor received durable rejected-outbox evidence; the run did not require a repository conflict row (conflictIds: []). Recovery occurred only after server-head reconciliation and a new canonical operation.
- **Retries and duplicate delivery: PASS.** Reconnection drained both offline operations; replaying an acknowledged operation did not increment the cloud revision.
- **Receipts, revisions, checkpoints, outbox integrity, accounting, and group isolation: PASS** at the final checkpoint.
- No application defect was identified by this synchronization workload.

## Remaining coverage gaps

- The preserved exact 50-expense fixture remains the evidence for exactly 25 committed transactions per group and its equal-split reconciliation. This focused workload intentionally used a smaller mutation set and must not be read as a second 50-expense run.
- This bidirectional workload intentionally did not cover every split method; the separate [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md) passes percentage, shares, adjustment, non-cash, bank/cash, third-party settlement, and the other supported diversity cases.
- Mounted Android UI and authenticated browser runtime remain **NOT RUN**; this is canonical service/integration evidence, not mounted UI evidence.
- Physical Android/AVD, APK/AAB, production Firebase, Hosting, deployment, and production-consumption measurements remain **NOT RUN**.
- GE-001 is unchanged: the user-action local-purge defect remains a confirmed finding from [08-task-001a-user-purge-path-result.md](08-task-001a-user-purge-path-result.md).
