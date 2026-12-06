# FinSync Ji — Development Handoff

## Authoritative checkpoint

- Repository: https://github.com/caricaturedlampoon/FinSync-Ji-Unified.git
- Checkout: unified repository containing src/, web/, docs/, scripts/ and android/.
- Branch: main.
- HEAD, origin/main and Development Baseline Zero tag v1.0.9-restored-baseline: 62a0112cde8a867dad4f2d7318f150457b7ff125.
- Worktree remains uncommitted; staged paths: none. Earlier authorized Phase 001B.1 and 001B.2 work is preserved.
- No reset, branch switch, commit, push, merge, deployment, build, APK/AAB generation or production access occurred.

## Current task

- Active task: docs/tasks/TASK_001B.md.
- Scope: Phase 001B.3 Member Protection Record.
- Status: PARTIAL; authenticated capture regression BLOCKED at manifest create Rules evaluation; owner acceptance pending.
- Phase 001B.2 is owner-accepted at implementation and isolated authenticated emulator level.
- Phase 001B.4 and later automatic final synchronization, acknowledgement, Virtual Last Member and cleanup orchestration remain on hold.
- Clean-start premise remains authoritative: no legacy migration, backfill, mixed-version support or compatibility layer.

## Finalized trust model

- FinSync Ji is intended for trusted group members who personally know one another.
- The canonical application is authoritative for integer-paise accounting, exhaustive financial pagination, capture completeness, reconciliation, historical protection and digest verification.
- Firebase remains responsible for authenticated access, active-editor membership, account isolation, storage, structural shape, revision fencing, atomic transactions, cross-document binding and committed-record immutability.
- No mandatory financial-head sequence, server verification cursor, Cloud Function, paid infrastructure or second financial engine was added.
- The earlier feasibility probe remains retained evidence: ten direct chunk accesses passed and the eleventh failed. It is resolved by policy clarification, not by claiming extra server-side headroom.

## Phase 001B.2 accepted evidence

- Result: docs/audits/split-expenses/16-task-001b-phase-001b2-result.md.
- Authenticated settlement matrix: 22/22 PASS.
- Targeted Rules coverage replay: 3/3 PASS.
- Creation, update, confirmation, rejection, reversal and soft deletion passed, including eligible changes in a group containing a departed member.
- Protected amount/createdAt changes, participant reassignment, new departed participation, stale predecessors/revisions, mismatched receipts and duplicate/incomplete writes were denied.
- Cloud/local integer-paise balances, financial revisions, receipts and outbox acknowledgement were checked.
- Exact Rules expression headroom remains unmeasured; production deployment was not run.

## Phase 001B.3 implementation

- src/services/firebase/memberProtection.ts performs deterministic documentId pagination of expenses and settlements, exhaustive decode/receipt checks, duplicate/malformed detection, member-specific retention, deterministic digests and bounded staging chunks.
- Chunks target 700,000 UTF-8 JSON bytes and use a conservative 8,000,000 estimated-byte aggregate staging budget with a 2,048-byte per-write allowance and a 400-write ceiling. Oversized or failed capture aborts before revocation.
- Member membershipGeneration is monotonic; protectionId is generation-specific. Re-invitation advances generation and clears the active binding without rewriting prior provenance.
- expenseWire.ts adds an immutable protectedMemberIds allocation index. Rules use it to preserve departed amount/payer/split/deletion facts without iterating arrays or calculating balances.
- groupPublication.ts captures before member.delete, rechecks the captured financial revision and staged manifest, then commits protection, member revocation, departed UID/slot indexes, group revision, receipt and account-scoped removal notice in one transaction.
- firestore.rules adds manifest/chunk access isolation, staged/committed transitions, chunk immutability, generation/revision/receipt binding and atomic notice predicates.
- Voluntary group.leave remains on the approved direct path; no automatic final synchronization or acknowledgement was added.

## Verification

- Authenticated demo-finsync-isolated Auth/Firestore integration: PASS, 19/19, on loopback 127.0.0.1:9099 and 127.0.0.1:8085 with Android Studio JBR. This covered access isolation, revision fencing, settlement authorization/overpayment behavior, re-invitation, atomic removal/notice, terminal cleanup, Stage 1 publication, the existing 60-operation financial workload and paise reconciliation.
- Group publication regression: PASS, 8/8, after correcting the outdated reinvitation assertion to preserve removedAt departure provenance while clearing deletedAt and active binding.
- Expense wire regression: PASS, 3/3. Rules variant regression: PASS, 2/2.
- Repository no-emit TypeScript: PARTIAL. Existing diagnostics remain in historical audit harnesses, including the retained feasibility audit; no changed runtime-source diagnostics were reported.
- Phase 001B.2 evidence above was reused; its 22/22 authenticated scenarios and 3/3 coverage replay were not repeated.
- The recorded 19/19 lifecycle run did not prove successful capture/finalization because its cloud-deletion-disabled branch intentionally denied removal. With the enabled flag, the same authenticated path first failed at the missing-manifest read (L1411); after the narrow missing-document read correction, the standalone capture harness remains BLOCKED at 0/1 on a null-evaluation denial at manifest create (L1417), despite verified manifest data, owner profile and active target member. The compact coverage endpoint shows the create path reached the state, manifest, member-existence and member-field branches; it does not identify the null-producing subexpression. Temporary `debug()` probes emitted successful authentication/editor evaluations, while `firestore-debug.log` provided no finer expression trace; a clause-level probe exceeded the Rules function ten-local-variable limit. All probes were removed and no legitimate create/denial pair or A–H capture result is claimed.
- Physical Android/Web testing, APK/AAB packaging, production Rules deployment and measured production consumption: NOT RUN.

## Resource and limitations

- Protection reads/writes occur only for involuntary removal; ordinary financial publication adds no protection history, listener or polling.
- Capture read cost scales with current financial heads and relevant receipts; retained storage scales with the removed member’s protected history.
- The 700,000-byte target is an application payload bound, not a measured Firestore wire-size guarantee. The aggregate staging estimate is 8,000,000 bytes with 2,048 bytes per write; no successful representative request has yet been measured. Exact Rules headroom and production usage are not established.
- Canonical application verification is stronger than the Firebase guarantee; the accepted trusted-group modified-client overpayment limitation remains.

## Documentation

- Phase result: docs/audits/split-expenses/17-task-001b-phase-001b3-result.md.
- Evidence index, TASK_001B.md, ARCHITECTURE.md and GROUP_LIFECYCLE_POLICY.md now record the finalized trust model and implementation.
- Run git diff --check before handoff completion.

## NEXT TASK — Resolve Phase 001B.3 manifest-create Rules blocker

Resolve the authenticated manifest-create null evaluation, rerun the focused capture matrix, and only then request owner acceptance. Do not begin Phase 001B.4 automatically.
