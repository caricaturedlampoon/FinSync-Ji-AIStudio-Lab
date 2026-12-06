# Task 001A — User-Action-to-Local-Purge Audit

## Run identity

- Date: 2026-12-05.
- Scope: previously published group whose cloud root, descendants, and tombstone were administratively deleted in the isolated recovery run.
- Shared entry points traced:
  - Android: `src/main.tsx` → `App` → shared `GroupExpenseProvider` → `SplitExpensesView` → shared `src/components/debts/GroupDetailView.tsx` → `DeleteGroupModal.tsx`.
  - Web: `web/main.tsx` → `web/WebApp.tsx` → `SplitAppRoot` → `web/context/GroupExpenseContext.tsx` → `web/components/debts/GroupDetailView.tsx` inline confirmation UI.
  - Both targets use the shared `src/hooks/useGroupExpenses.ts`, IndexedDB repository, cloud reconciliation, and `groupDeletion.ts` orchestration; their final UI wrappers differ.
- Audit-only: no application, dependency, Firebase rule, production, commit, or push change.

## Verification used

- Existing exact 50-expense fixture and latest 19/19 emulator evidence were preserved and not repeated.
- The focused recovery harness [07-task-001a-recovery.audit.ts](07-task-001a-recovery.audit.ts) already established the real isolated-emulator precondition: published group, five members, deleted cloud root/tombstone, older backup restoration, actual `not_found`, index cleanup, persistent pending synchronization blocker, and direct local purge.
- Focused code-path regression command:

```text
node --experimental-test-module-mocks --import tsx --test src/groupExpenseRepository/groupDeletionEngine.test.ts src/services/backupGroupReconciliation.test.ts
```

Result: **PASS**, 19 tests passed, 0 failed. This validates the deletion/recovery orchestration and distinctions in isolation; it is not mounted Android/Web UI evidence.

## Actual user-action path

| Stage | Observed implementation | Disposition |
| --- | --- | --- |
| Open removal action | Android shared `GroupDetailView` opens `DeleteGroupModal`; Web `GroupDetailView` opens its inline shared-group confirmation for a non-deleted, non-terminal local copy | PASS, source-traced |
| Eligibility | Modal calls `evaluateDeletionEligibility(group.id)`. For an active published group with durable pending cloud operations, repository eligibility reports `terminal_close`, `eligible: false`, and a pending-sync reason. Pending/rejected/conflict guards apply to normal active/terminal closure | PASS, guard behaves as designed |
| Dialog recovery controls | Android ineligible modal renders reasons and only optionally clears rejected errors for terminal/non-active groups. Web renders the eligibility reasons and disables the action button while `eligible` is false. Neither UI offers local purge for a pending operation or confirmed missing cloud root | FAIL for required recovery path |
| Closure orchestration | `useGroupExpenses.deleteGroupWithMode` calls `executeSequencedGroupClosure`. Shared terminal closure first requires outbox synchronization and `confirmSharedGroupClosure`; durable local purge is reached only after cloud confirmation | PASS, normal safety guard |
| Missing cloud | Actual recovery evidence classified the deleted root as `not_found`. `reconcileRestoredGroupsWithCloud` clears rejected errors and removes the stale user index, but preserves the local group and does not create a local tombstone or purge pending operations | PASS for non-republication/index cleanup; insufficient for user removal |
| Permanent purge fallback | `hardDeleteGroupPermanently` is exposed to the Web deleted-groups list for “Delete Forever”, but the repository requires a deleted, never-published `local_only` group with local provenance. It cannot purge the previously published group | FAIL as a recovery route for this case |
| Local purge primitive | `purgeGroupStoresAndRecordTombstone` did pass in the focused harness after confirmed missing cloud, retaining a local tombstone. It is not directly reachable from the ordinary stale-group UI path | PASS at repository level; not user-action evidence |
| Personal ledger | The sequenced hook passes the real personal-ledger callbacks and the focused harness preserved the existing personal transaction while removing generated group postings. Because the UI path remains blocked, it does not silently alter personal records while blocked | PASS for exercised integration/preservation |
| Republication prevention | Missing-cloud reconciliation does not call publication. Restoring the deleted published group through `restoreGroupInCloud` would fail with “not found”; repeated blocked closure attempts did not republish | PASS |
| Error distinction | Actual focused evidence distinguished `not_found`, `permission-denied` for revoked membership, and `network_error/unavailable` for an unreachable endpoint | PASS |

## Finding GE-001

**Classification: CONFIRMED DEFECT.**

For an ordinary authenticated user viewing a locally retained copy of a previously published group whose cloud records are completely gone, a durable pending synchronization operation leaves the group ineligible for the normal closure flow. The dialog offers no local-only recovery action, and the only permanent-purge API rejects published groups and is not wired to this state. Therefore the user cannot complete safe user-controlled local removal through the Android or Web application path.

The defect is the missing recovery route after verified cloud absence. The synchronization guard itself is expected for normal shared closure: it prevents local purge while a published group could still require cloud membership or financial synchronization. The focused audit does not support weakening that guard or deleting pending financial operations implicitly.

## Confirmed behavior and remaining gaps

- **PASS:** real administrative emulator hard-delete, missing-cloud classification, membership-index cleanup, no republication, persistent blocking, personal-ledger preservation, and error-state distinction.
- **PASS:** focused deletion/recovery integration tests, 19/19.
- **PARTIAL:** full user-action-to-purge flow; repository purge works, but the ordinary UI path cannot invoke it for this published/missing-cloud/pending-sync state.
- **NOT RUN:** mounted Android UI, authenticated browser runtime, physical Android/Web testing, split-method diversity, and independent bidirectional financial synchronization. The source path is shared, but source tracing is not a mounted-rendering claim.
- No application correction is authorized or made by this audit.
