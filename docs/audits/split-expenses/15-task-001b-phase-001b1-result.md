# Task 001B.1 — Local Removal and Recovery Result

Date: 2026-12-05
Scope: Phase 001B.1 only — GE-001 and GE-003 local removal/recovery corrections.
Classification: shared Android/Web source, Android personal-ledger callback integration, documentation.
Production access, Firebase rules, dependencies, releases, builds, commits and pushes: NOT RUN.

## Result

Phase 001B.1 implementation is accepted at implementation level. Physical Android and authenticated Web acceptance is deferred to Phase 001B.6. The shared deletion path now supports:

- authoritative missing-cloud recovery after a server not_found result;
- historical member resolution for active, removed and left stable member records;
- stable actor-member provenance for leave/remove mutations;
- account-scoped journal and tombstone recovery metadata;
- explicit discard confirmation for unresolved local operations, with safe operation summaries, cancellation before mutation, original-status diagnostics and non-publishable tombstone metadata;
- mode-separated Keep Ledger and Complete Deletion callback paths;
- platform-specific local-removal action wording;
- existing crash-resumable journal sequencing and no-republication tombstones.

GE-002 remains NOT REPRODUCED and was not changed. Phase 001B.2 is implemented separately and awaits owner review; Phase 001B.3 and later remain on hold.

## Implementation trace

### GE-001 — missing-cloud recovery

useGroupExpenses.ts now uses the existing authoritative cloud lookup service and preserves its distinct outcomes:

- not_found: enables local_remove with localRemovalReason: missing_cloud;
- permission_denied: blocks local removal and reports cloud authorization denial;
- network_error: blocks local removal and reports that cloud absence was not established;
- found/terminal: synchronizes terminal metadata and does not treat the group as missing.

The lookup is performed only when the existing deletion eligibility is blocked in a published group, avoiding a routine cloud read for ordinary eligible closure. The submit path rechecks a cached not_found result before invoking local recovery.

groupDeletion.ts carries verified absence through the sequenced path, bypasses ordinary shared leave/terminal-closure orchestration only for the verified local-recovery case, and forces skipCloudDeleteQueue. Ordinary active-member closure guards remain unchanged.

indexedDbRepository.ts records cloudRecoveryStatus and cloudRecoveryCheckedAt in the deletion journal. The account tombstone remains authoritative after local purge, so restored or stale remote records cannot be republished automatically.

### GE-003 — former-member local removal

groupExpenseUiRepository.ts now has a historical resolver that matches the account UID to stable active, removed, or left membership identity. Keep Ledger uses this resolver to build closed history and no longer fails solely because the former member is absent from the active roster.

useGroupExpenses.ts now assigns actorMemberId from the current stable member identity for actual leave/remove mutations. Keep Ledger continues to invoke the historical-history callback only in keep_ledger mode. Complete Deletion does not invoke the Keep Ledger identity resolver; it remains on the independent impact-preview and personal-ledger removal callback path.

DeleteGroupModal.tsx labels the modes as Keep Ledger Entries and Complete Deletion. Local actions are labelled Remove Group Locally for an already departed Android member, Remove Local Copy for verified missing cloud on Android, and Remove from This Device on Web. Existing preview, checkbox and DELETE confirmation gates remain.

### Durable unresolved-operation disposition

Before personal-ledger mutation, exceptional local removal now requires explicit discard consent when unresolved operations exist. The eligibility path exposes only safe summaries: operation type, description and amount where available. The UI explains that discard does not reverse committed cloud transactions and cancellation leaves records unchanged.

The intent transaction then captures selected deletion mode, affected expense and settlement IDs, verified missing-cloud status when applicable, unresolved operation IDs, original statuses, explicit consent and disposition reason. Payloads are purged with the local group only after this journal is durable; the account-scoped tombstone retains diagnostic IDs, original statuses, consent and disposition without retryable payloads. Discarded operations are never retried, republished or marked synchronized, and no cloud-delete queue is created for local removal. Ordinary shared leave and temporary connectivity/recoverable-conflict handling remain unchanged.

## Verification

### Focused automated tests

PASS:

- Focused deletion/recovery/identity set: 32/32 PASS in the combined run; this includes cancellation before discard, confirmed discard, diagnostic tombstone retention, no cloud-delete queue, crash-resume and ambiguous historical identity.
- KeyboardAwareDialogs.test.tsx Delete Group case: 1/1 PASS, preserving impact preview and Complete Deletion confirmation.
- The earlier 29/29 deletion, 1/1 targeted missing-cloud, 5/5 UI-repository and 1/1 dialog counts overlap this run and are not added again.
- git diff --check: PASS.

The repository-wide TypeScript check remains PARTIAL/FAIL due pre-existing type errors in retained audit harness files under docs/audits/split-expenses/ (including 06, 07, 09, 10 and 11). No changed application source file was reported by that run.

### Isolated emulator verification

PASS, reused the previously completed focused recovery harness (not repeated because this refinement changes local disposition only and does not change Firebase rules or emulator services):

- Command: firebase.cmd emulators:exec --only auth,firestore --project demo-finsync-task001a-recovery --non-interactive "node --import tsx docs/audits/split-expenses/07-task-001a-recovery.audit.ts"
- Auth: 127.0.0.1:9099
- Firestore: 127.0.0.1:8085
- Exit code: 0; clean emulator shutdown.
- Existing recovery evidence again passed administrative hard deletion, older-backup restoration, actual not_found/permission/network distinction, index cleanup, persistent synchronization blocking, no republication and personal-ledger helper preservation.

The emulator harness does not claim mounted Android/Web orchestration; its previously documented split-method and independent bidirectional gaps remain unchanged.

### Mounted and physical verification

- Shared mounted-component Delete Group test: PASS for the existing Web-style component harness.
- Physical Android UI: NOT RUN; no APK build/install was authorized.
- Authenticated browser runtime: NOT RUN.
- Android Keep Ledger and Complete Deletion physical callback execution: NOT ESTABLISHED. Source paths are separated, but owner acceptance should include both mounted modes.

## Remaining limitations and defects

- GE-001: confirmed defect corrected in the authorized local orchestration path; verified not_found recovery now has explicit discard disposition when unresolved local operations exist. Firestore rules were not changed.
- GE-003: confirmed defect corrected in the shared historical resolver and Keep Ledger orchestration. Complete Deletion remains an independent callback path; physical execution is still unverified.
- GE-002: NOT REPRODUCED; no speculative correction.
- Member-specific Firestore settlement safeguards are now covered by Phase 001B.2; expense payer/split rule-level authorization and the Member Protection Record remain deferred to Phase 001B.3. The focused Phase 001B.2 result is recorded separately.
- No APK/AAB, physical Android, authenticated browser, production Firebase or measured production resource verification was performed.

## Changed application files

- src/hooks/useGroupExpenses.ts
- src/hooks/groupExpenseUiRepository.ts
- src/components/debts/DeleteGroupModal.tsx
- src/components/debts/GroupDetailView.tsx
- src/components/debts/GroupSplitView.tsx
- src/groupExpenseRepository/domain.ts
- src/groupExpenseRepository/repository.ts
- src/groupExpenseRepository/indexedDbRepository.ts
- src/groupExpenseRepository/groupDeletion.ts
- focused tests in src/groupExpenseRepository/groupDeletionEngine.test.ts and src/hooks/groupExpenseUiRepository.test.ts
- AGENTS.md clean-start Group Expenses compatibility clarification

## Acceptance disposition

Phase 001B.1 is accepted at implementation level. Physical Android and authenticated Web acceptance is deferred to Phase 001B.6; Phase 001B.2 implementation is documented separately and awaits owner review.
