# Task 001B — Phase 001B.3 Member Protection Record Result

- Date: 2026-12-06
- Status: PARTIAL; AUTHENTICATED CAPTURE REGRESSION BLOCKED; OWNER ACCEPTANCE PENDING
- Scope: shared Android/Web source, local Firestore Rules and documentation
- Phase 001B.2: owner-accepted implementation and isolated authenticated emulator verification (22/22 scenarios; 3/3 targeted coverage replay), retained and reused.
- Phase 001B.4 and later: on hold.

## Final trust decision

The owner resolved the prior capture-completeness blocker by policy clarification. FinSync Ji is intended for trusted group members who personally know one another; deliberately modified financial clients are outside the supported financial threat model. The canonical application is the sole authority for financial correctness, exhaustive capture completeness, reconciliation, historical protection and digest verification.

Firebase remains responsible for authenticated access, active-editor membership, account isolation, storage, structural integrity, revision fencing, atomic transactions, cross-document binding and committed-record immutability. No mandatory financial-head sequence, server verification cursor, Cloud Function or second financial engine was added.

The previous feasibility probe remains valid evidence of Firestore document-access limits: ten direct chunk accesses passed and the eleventh failed. It is not a blocker under the finalized trust model and was not repeated.

## Schema and implementation

- Member.membershipGeneration is monotonic per stable member slot; missing legacy-shaped local records resolve to generation 1.
- Member.protectionId identifies the generation-specific manifest. Re-invitation increments the generation and clears the active protection binding; prior departure provenance is retained.
- groups/{groupId}/memberProtections/{protectionId} stores the manifest. It binds group, member, generation, removed UID, removal operation, capture/boundary financial revisions, entity/chunk counts, protection/causal/zero-balance digests and departure provenance.
- memberProtections/{protectionId}/chunks/{chunkId} stores deterministically ordered expense/settlement entries and per-chunk digests. Chunks target 700,000 UTF-8 JSON bytes; staged writes now use a conservative 8,000,000-byte aggregate batch budget with 2,048 bytes per-write overhead allowance and a 400-write ceiling. A single oversized entry fails capture rather than being silently truncated.
- Expense wire documents carry an immutable protectedMemberIds index. Rules use the index to preserve amount, payer, split and deletion facts for departed slots without iterating payer/split maps or calculating balances.
- The account-scoped removal notice binds member, UID, generation, protection id, digest, operation and financial boundary.

## Capture and finalization

src/services/firebase/memberProtection.ts reads expenses and settlements in deterministic documentId() pages of 200, detects duplicate or malformed heads, decodes every expense, verifies every relevant operation receipt, verifies settlement digests, retains only records involving the target stable member slot, sorts entries deterministically, computes protection/causal/zero-balance digests and stages the manifest/chunks.

groupPublication.ts invokes capture before member.delete. The transaction rechecks that the target is still active, the staged manifest is present and unchanged, and the captured financial revision is immediately before the revision being committed. It then commits the manifest, member tombstone and generation binding, departed UID/slot indexes, group financial revision, operation receipt and account-scoped notice in the existing atomic transaction. A stale revision, missing/replaced manifest or failed canonical capture aborts before membership revocation. Repeated operation IDs remain idempotent through the existing receipt path.

Rules permit staging only to active editors, allow an active editor to confirm a missing staging manifest before create, deny staging reads to the target UID, expose committed protection only to the removed UID, reject direct chunk updates, require committed manifest/member/revision/receipt binding, and preserve removed-member mutation denial. Ordinary financial operations do not write protection history.

## Verification

- Firestore Rules compile/load and authenticated evaluation: PASS. Isolated demo-finsync-isolated Auth/Firestore emulators used loopback endpoints 127.0.0.1:9099 and 127.0.0.1:8085; no production access.
- Authenticated emulator integration: PASS, 19/19 tests. This included group/member publication, access isolation, concurrent revision fencing, settlement recorder authorization and canonical overpayment rejection, re-invitation, removal notice, atomic removal/lifecycle gates, terminal cleanup, Stage 1 fixture publication, the existing 60-operation two-group financial workload, and local/cloud paise reconciliation.
- Group publication regression: PASS, 8/8. The reinvitation expectation was corrected to require preserved removedAt departure provenance while deletedAt/active binding fields remain cleared.
- Expense wire regression: PASS, 3/3. Rules variant regression: PASS, 2/2.
- Repository no-emit TypeScript check: PARTIAL. Existing diagnostics remain in historical audit harnesses, including the retained feasibility audit; no changed runtime-source diagnostics were reported.
- Phase 001B.2 settlement matrix: reused owner-accepted 22/22 authenticated scenarios and 3/3 coverage replay.
- The recorded 19/19 lifecycle run did not prove successful capture/finalization: with the cloud-deletion flag disabled it exercised the expected denial branch. With `FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED=true`, the same authenticated path first failed at the missing-manifest read (L1411); after the narrow missing-document read correction, the standalone capture harness remains BLOCKED at 0/1 on a null-evaluation denial at manifest create (L1417), despite verified owner profile, active target membership, target UID, generation, revisions, digests and provenance. The compact `/emulator/v1/projects/<demo-project-id>:ruleCoverage` report shows the create branch reaches the state, `validManifest`, member-existence and member-field nodes. Temporary `debug()` probes showed successful authentication/editor evaluations, but `firestore-debug.log` did not expose a finer failing expression; a clause-level probe exceeded the Rules ten-local-variable limit. Probes were removed. No legitimate create/unauthorized-denial pair, A–H scenario or direct payload headroom is claimed. The exact null-producing subexpression remains unresolved.
- Physical Android/Web testing, APK/AAB, production Rules deployment and measured production consumption: NOT RUN.

## Resource and limitation report

Protection reads and writes occur only for an involuntary removal. Ordinary expense/settlement publication adds no protection writes, listeners, polling or dependencies. Capture reads scale with the current expense/settlement heads and relevant receipts; retained storage scales with the removed member's protected entries. The 700,000-byte target is an application payload bound, not a measured Firestore wire-size guarantee. The implementation now budgets aggregate staging batches at 8,000,000 estimated bytes with a 2,048-byte per-write allowance; no successful representative capture has yet measured actual emulator request bytes. Exact expression headroom and production consumption remain unestablished.

The canonical application, not Firestore Rules, verifies completeness, balances and digests. The accepted trusted-group modified-client overpayment limitation remains. Automatic protected-history download, acknowledgement, removed-to-left transition, Virtual Last Member and terminal cleanup remain later phases.

## Changed files

- src/services/firebase/memberProtection.ts (new)
- src/services/firebase/memberProtection.integration.test.ts (focused capture harness; blocked at manifest staging)
- src/services/firebase/groupPublication.test.ts
- src/services/firebase/firestoreEmulator.integration.ts
- src/services/firebase/groupPublication.ts
- src/services/firebase/expenseWire.ts
- src/groupExpenseRepository/domain.ts
- src/groupExpenseRepository/indexedDbRepository.ts
- src/groupExpenseRepository/repository.ts
- src/services/firebase/groupSyncBridge.ts
- src/hooks/groupExpenseUiRepository.ts
- src/types/groupExpense.ts
- firestore.rules
- AGENTS.md
- ARCHITECTURE.md
- docs/GROUP_LIFECYCLE_POLICY.md
- docs/tasks/TASK_001B.md
- docs/audits/split-expenses/04-evidence-index.md
- DEVELOPMENT_HANDOFF.md

git diff --check is required before handoff. No commit, push, deployment, build or production access occurred.

## NEXT TASK

Resolve the authenticated manifest-create Rules null-evaluation blocker, then rerun the focused capture matrix before owner acceptance of Phase 001B.3. Phase 001B.4 remains on hold.
