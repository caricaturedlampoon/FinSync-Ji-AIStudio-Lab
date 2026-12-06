# Task 001A Split-Expenses Audit

This directory records reproducible evidence and the current disposition of Task 001A. It is an audit record, not a production or physical-device claim.

## Documents

- [00-task-001a-status.md](00-task-001a-status.md) — authoritative scope and scenario matrix.
- [01-financial-fixture.md](01-financial-fixture.md) — exact fixture and paise reconciliation.
- [02-sync-convergence.md](02-sync-convergence.md) — two-client convergence evidence.
- [03-lifecycle-recovery-deletion.md](03-lifecycle-recovery-deletion.md) — lifecycle, backup, closure, and deletion evidence.
- [04-evidence-index.md](04-evidence-index.md) — provenance and supporting evidence.
- [05-task-001a-current-emulator-run.md](05-task-001a-current-emulator-run.md) — prior supporting 19/19 run.
- [06-task-001a-exact-fixture.audit.ts](06-task-001a-exact-fixture.audit.ts) — dedicated exact-fixture harness.
- [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md) — corrected exact-run result.
- [07-task-001a-recovery.audit.ts](07-task-001a-recovery.audit.ts) — focused hard-delete/recovery harness.
- [07-task-001a-recovery-result.md](07-task-001a-recovery-result.md) — focused run result and classifications.
- [08-task-001a-user-purge-path-result.md](08-task-001a-user-purge-path-result.md) — shared Android/Web action-path audit and GE-001 finding.
- [09-task-001a-bidirectional-result.md](09-task-001a-bidirectional-result.md) — independent A/B bidirectional synchronization result.
- [10-task-001a-financial-diversity.audit.ts](10-task-001a-financial-diversity.audit.ts) — focused financial diversity harness.
- [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md) — split-method and settlement diversity result.
- [11-task-001a-ge002-result.md](11-task-001a-ge002-result.md) — eight-scenario departure/closure service audit, classified NOT REPRODUCED.
- [12-task-001a-ge003-result.md](12-task-001a-ge003-result.md) — former-member Android evidence, shared source trace, and GE-003 confirmed defect.
- [03-lifecycle-recovery-deletion.md](03-lifecycle-recovery-deletion.md) — lifecycle disposition and remaining gaps.

## Bottom line

The preserved exact run passes the required 50-expense fixture, independent paise reconciliation, and two-client convergence. The focused isolated recovery run passes actual emulator administrative hard-delete, older-backup reconciliation without republication, membership-index cleanup, error classification, persistent sync blocking, and personal-ledger preservation. The independent bidirectional and financial-diversity audits also pass their focused isolated scenarios. The shared Android/Web action-path audit confirms GE-001: ordinary users cannot invoke local-only removal for the missing-cloud/pending-sync state. GE-003 is a separate confirmed former-member identity-resolution defect documented in the Android evidence audit. Task 001A was accepted and closed with findings on 2026-12-05; remediation planning is in [TASK_001B.md](../../tasks/TASK_001B.md).
