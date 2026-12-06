# Task 001B — Final Technical Implementation Specification

## Status, authorization and clean-start premise

- Status: **PHASE 001B.3 IMPLEMENTED WITH FOCUSED VERIFICATION; OWNER ACCEPTANCE PENDING; PHASE 001B.2 ACCEPTED**.
- Phase 001B.1 is implementation-accepted, with physical Android and authenticated Web acceptance deferred to Phase 001B.6. The owner accepted Phase 001B.2 implementation and emulator verification and authorized Phase 001B.3. Phase 001B.4 and later remain on hold.
- GE-001 remains **CONFIRMED DEFECT**.
- GE-002 remains **NOT REPRODUCED**; no speculative platform-specific correction is authorized.
- GE-003 remains **CONFIRMED DEFECT**.
- Task 001A was accepted with findings, not as an unconditional PASS. Its harnesses and reports remain retained.
- Baseline: main at 62a0112cde8a867dad4f2d7318f150457b7ff125, remote https://github.com/caricaturedlampoon/FinSync-Ji-Unified.git.
- Scope classification: shared source affecting Android and Web, plus Firebase rules/schema design; implementation and deployment remain separately gated.

The owner has provided a clean-start premise:

- there are zero existing users;
- production Firestore is clean;
- no existing cloud groups require migration;
- no previous application version must remain compatible.

This premise is used only for design. It is not authorization to access, clear, seed, or modify production Firebase. The implementation may use the final schema directly and must not add legacy conversion, historical backfill, mixed-version reads, compatibility branches, or migration-only fields. Future backup/restore, offline recovery, multi-device synchronization, account isolation, historical identity, and tombstone safeguards remain required for newly created data.

## Objective

Correct the evidence-supported group lifecycle defects and add member-specific financial protection without weakening:

- active-member authorization and ordinary shared-group closure safeguards;
- integer-paise accounting, split methods, settlement validation, and overpayment prevention;
- stable historical member identity and provenance;
- offline-first IndexedDB boundaries, durable outbox, receipts, revisions, checkpoints, journals, conflicts, and tombstones;
- Android-only personal-ledger isolation;
- no-republication after terminal or missing-cloud removal; or
- Firebase Spark resource discipline.

The approved final-synchronization scope is the removed member's own protected financial history. It is not immutable storage or reconstruction of every unrelated historical group revision.

## Accepted evidence baseline

- Exact five-member fixture: PASS. Two published groups, two authenticated members, three invited-only members, 25 committed expenses per group, independent paise reconciliation, and separate client convergence.
- Focused recovery: PASS for administrative hard deletion, missing-cloud classification, index cleanup, no republication, persistent synchronization blocking, obsolete backup recovery, and personal-ledger preservation.
- Independent bidirectional synchronization: PASS for distinct authenticated contexts and repositories with offline operations, conflicts, duplicate delivery, retries, reconnection, receipts, revisions, outbox integrity, and group isolation.
- Financial diversity: PASS for supported split methods, multiple payers, selected and invited-only participants, uneven amounts, one-paise rounding, edits, deletion, and settlement variants.
- GE-001: confirmed ordinary user-action-to-local-purge defect after authoritative cloud absence with durable pending synchronization.
- GE-002: not reproduced in eight service-level scenarios; mounted Android/Web orchestration remains unverified.
- GE-003: confirmed former-member identity-resolution and local-removal defect; Phase 001B.1 now uses historical stable-member resolution and separates Keep Ledger from Complete Deletion callback paths. Physical Android/Web execution remains pending owner acceptance.

Phase 001B.1 result: [15-task-001b-phase-001b1-result.md](../audits/split-expenses/15-task-001b-phase-001b1-result.md). Focused repository, UI-component and isolated recovery-emulator verification passed; the repository-wide type check remains blocked by pre-existing audit-harness type errors. No Phase 001B.2+ architecture, rules or schema was implemented.
- Existing 393 passing tests and the latest 19/19 emulator result are preserved and are not repeated by this specification.

Evidence references:

- docs/audits/split-expenses/04-evidence-index.md
- docs/audits/split-expenses/08-task-001a-user-purge-path-result.md
- docs/audits/split-expenses/09-task-001a-bidirectional-result.md
- docs/audits/split-expenses/10-task-001a-financial-diversity-result.md
- docs/audits/split-expenses/11-task-001a-ge002-result.md
- docs/audits/split-expenses/12-task-001a-ge003-result.md
- docs/audits/split-expenses/14-task-001b-final-historical-sync-virtual-last-member-feasibility.md
- docs/GROUP_LIFECYCLE_POLICY.md
- docs/FINSYNC_RELIABLE_SYNC_ARCHITECTURE.md

## Non-goals and hard boundaries

- Do not build a second repository, database, outbox, synchronization engine, permanent listener, polling loop, privileged client, Cloud Function, or paid backend.
- Do not store every financial revision immutably.
- Do not grant a removed or left member active mutation permission.
- Do not use a Member Protection Record as a substitute for canonical expense or settlement validation.
- Do not treat Firestore rules as an independent balance calculator or proof of IndexedDB persistence.
- Do not silently discard pending, leased, rejected, conflicted, dependency-blocked, or unresolved financial operations.
- Do not republish missing, deleted, terminal, or locally purged groups from backups or stale local state.
- Do not merge personal and group IndexedDB stores.
- Do not modify unrelated personal accounts, debts, transactions, contacts, investments, or records.
- Do not change accepted group-ledger-only, bank/cash, non-cash, third-party settlement, or split-method policies.
- Do not deploy intermediate schemas, rules, or artifacts. Each phase requires owner checkpoint approval before implementation proceeds.

## Approved lifecycle contract

### Membership states

- pending: invited slot not claimed by an authenticated account.
- active: authenticated member with current shared authorization.
- removed: involuntarily removed; active access revoked; protected final synchronization remains pending.
- left: membership termination and required final synchronization are acknowledged.

Voluntary departure requires zero outstanding balance and required synchronization, then transitions directly from active to left after acknowledgement. No artificial settlement is created.

Authorized involuntary removal requires the target's zero balance and required synchronization. It transitions active to removed, records immutable original provenance, removes the UID from active membership, and revokes shared mutation authorization immediately.

Removed and left members are excluded from active rosters, new expense and settlement selections, and current mutation authorization. Their stable member identity, historical attribution, and departure provenance remain available only for approved historical operations.

### Final synchronization

On reconnection, a removed UID automatically receives its authoritative removal status and protected member-specific financial records. The application disables shared editing, verifies payer amounts, split allocations, settlements, attribution, receipts, causal proof, zero-balance boundary, and durable local persistence, then writes one idempotent UID-level acknowledgement and transitions removed to left. There is no manual acknowledgement button or mandatory manual synchronization.

Unrelated group records are not reconstructed and later unrelated revisions are not exposed to the removed UID.

### Terminal closure and Virtual Last Member

The last active member may logically close a group while removed members remain offline, after existing synchronization and confirmation requirements. Closure may discard outstanding group obligations after explicit warning without synthetic settlements or personal-ledger erasure.

Physical descendant cleanup waits until every eligible removed UID is acknowledged. The UID/device that completes the final eligible acknowledgement becomes the Virtual Last Member cleanup actor. This is restricted terminal cleanup authority, not active membership. The existing fenced cleanup lease, resumable batches, expiry and terminal tombstone remain authoritative.

Invited-only members that never claimed membership do not block cleanup. Multiple devices for one UID share one acknowledgement; other devices may retain incomplete local history with a warning and cannot mutate or authorize cleanup from that incomplete state.

### Local removal and recovery

Former-member local removal does not require renewed active membership or a new settlement.

- Android Keep Ledger preserves personal financial records and detaches group linkage.
- Android Complete Deletion requires the existing preview/fingerprint/confirmation path and removes only verified group-linked postings.
- Web local removal affects only the Web-local group copy and never Android personal records.
- Missing-cloud recovery requires authoritative not_found classification distinct from permission denial, revoked membership, terminal state, and connectivity failure.
- Normal pending operations retain synchronization/retry and recoverable conflicts retain resolution. Exceptional local removal after authoritative not_found or confirmed membership termination requires explicit discard consent when unresolved operations exist; the UI shows count/details and explains that discard does not reverse committed cloud transactions.
- Consent, operation IDs, original statuses, disposition reason and selected mode are journaled before destructive execution. Payloads may then be purged, while diagnostic IDs/disposition remain in the account-scoped tombstone and discarded operations are never retried, republished or marked synchronized.
- Account-scoped tombstones prevent restore, discovery, retry, and publication from recreating a locally purged group.

## Final proposed architecture

### Existing Firestore paths retained

- groups/{groupId}: group root, active membership arrays, financialRevision, terminal state, cleanup status, cleanup lease, terminal provenance, and compact terminal tombstone fields.
- groups/{groupId}/members/{memberId}: stable member slot, status, UID, membership generation, departure provenance, last operation and historical identity.
- groups/{groupId}/expenses/{expenseId}, payers, splits: current financial heads and allocation rows.
- groups/{groupId}/settlements/{settlementId}: current settlement heads.
- groups/{groupId}/receipts/{receiptId}: operation receipts and revision evidence.
- groups/{groupId}/activity/{activityId} and changeLog where already used: activity and causal evidence.
- users/{uid}/groupIndex/{groupId}: account-scoped discovery index.
- users/{removedUid}/removalNotices/{groupId}: existing user-scoped removal notice path.
- local IndexedDB group stores, outbox, checkpoints, remote history, journals and tombstones remain the device source of immediate local state.

### New member-protection paths

Use a new collection under the existing group root:

- groups/{groupId}/memberProtections/{protectionId}
- groups/{groupId}/memberProtections/{protectionId}/chunks/{chunkId}
- groups/{groupId}/memberProtections/{protectionId}/acknowledgement/current

protectionId is a stable composite of memberId and membershipGeneration. It never changes when the group is renamed, restored locally, or later re-invited. A later membership generation receives a different protectionId and cannot overwrite the prior record.

Use one existing group-root lifecycle document for cleanup summary where the existing root size permits. If the root cannot safely contain the summary, use groups/{groupId}/lifecycle/cleanupGate as an approved schema extension, not a parallel repository.

### Protection manifest fields

The manifest is immutable after committed capture except for acknowledgement state and terminal cleanup bookkeeping:

- schemaVersion: integer.
- protectionId: string.
- groupId: string.
- memberId: stable string.
- membershipGeneration: integer.
- removedUid: Firebase UID string.
- state: staging, committed, acknowledged, blocked, or cancelled.
- removalOperationId: string.
- removalBoundaryFinancialRevision: non-negative integer.
- captureFinancialRevision: non-negative integer.
- protectedEntityCount: non-negative integer.
- chunkCount: non-negative integer.
- protectedDigest: canonical digest of ordered protected payloads.
- causalDigest: digest of receipt and causal ancestry evidence.
- zeroBalanceDigest: digest of the canonical zero-balance proof inputs.
- departureKind: voluntary or involuntary; protection capture is required for involuntary removal.
- departureProvenance: immutable actor UID, actor member ID when available, operation ID and committed timestamp.
- createdAt and committedAt: server timestamps.
- acknowledgedUid, acknowledgedAt and acknowledgementDeviceId: optional fields written only by the approved acknowledgement transaction.
- cleanupEligibleAt and cleanupDeletedAt: optional lifecycle fields.

The manifest does not claim that Firestore calculated the balance or verified local persistence. Those facts are client-verified and recorded as digests plus receipts.

### Protected chunk payload

Each chunk is immutable after commit and contains:

- schemaVersion, protectionId, chunkId, sequence, totalChunks, entityCount and payloadDigest;
- ordered expense entries for protected expenses;
- ordered settlement entries for protected settlements;
- the member slot and departure provenance reference when needed for local attribution.

An expense entry contains expenseId, groupId, amountPaise, currency, date/time, split mode, title/category context needed for local history, the complete payer rows and split rows for that protected expense, the removed member's payer and split amounts, source financial revision, source operation ID, receipt ID and payload digest.

A settlement entry contains settlementId, payerMemberId, receiverMemberId, amountPaise, currency, classification, status, date, confirmation/reversal fields, source financial revision, source operation ID, receipt ID and payload digest.

All amounts remain integer paise. The protected payload is a historical verification record, not a new ledger authority. Canonical local balance reconciliation must still run before acknowledgement and local ledger callbacks.

### Removal notice and acknowledgement fields

The existing user-scoped removal notice is extended with:

- memberId, removedUid, removedByUid and removedAt;
- removalOperationId;
- removalBoundaryFinancialRevision;
- protectionId and protectedDigest;
- noticeState: pending, available, acknowledged or blocked;
- schemaVersion.

The acknowledgement/current document contains:

- protectionId, groupId, memberId, membershipGeneration and removedUid;
- removalOperationId and protectedDigest;
- acknowledgementState: acknowledged;
- acknowledgedAt and acknowledgedByDeviceId;
- localPersistenceDigest and verificationVersion;
- no active-write capability or financial mutation fields.

The acknowledgement is UID-scoped. A second authenticated device may observe the same acknowledgement and warn if its local copy is incomplete; it must not create a second acknowledgement or authorize active edits.

### Cleanup gate and lease

The cleanup summary records:

- terminalState and terminalOperationId;
- eligibleProtectionIds;
- acknowledgedProtectionIds;
- unclaimedInviteCount;
- virtualLastMemberUid and virtualLastProtectionId;
- cleanupGateState: open, waiting_for_acknowledgement, eligible, running, complete or blocked;
- cleanupGateDigest.

The existing groups/{groupId}.cleanupLease and cleanupFenceCounter remain the lease primitive. Lease acquisition additionally requires terminal state, cleanupGateState eligible, all eligible protection IDs acknowledged, an authenticated UID equal to virtualLastMemberUid or another explicitly approved terminal cleanup actor, a valid non-expired lease, and the current fence token.

The tombstone retains group ID, terminal provenance, deleted/departed UID sets, protection acknowledgement digest, cleanup status and no-republication state. It is never deleted by descendant cleanup.

## Protection capture and removal sequence

### Small protected datasets

Where the protected payload and all required reads fit Firestore transaction limits:

1. The active authorized remover confirms required synchronization and zero balance using canonical client calculation plus the existing server financial-zero verification.
2. The application reads the current root, member, protected expense heads/children, settlements, receipts and causal records.
3. The application computes ordered protected payloads, protectedDigest, causalDigest and zeroBalanceDigest.
4. One Firestore transaction re-reads the root and protected heads, verifies financialRevision has not changed, verifies the target is still active and the operation dependencies are committed, writes the manifest and chunks, writes the removed member state, removes the UID from active memberUIDs, updates the departed UID set, writes the member.delete receipt/root revision, and writes the durable user-scoped removal notice.
5. The transaction commits only if all digests and the financial revision fence match. If the fence fails, no membership revocation occurs and the capture retries from a new authoritative revision.
6. The local outbox records the committed operation and the local repository applies the removed state, manifest digest and durable journal stage.

The notice is part of the committed lifecycle transaction wherever Firestore transaction limits permit. It is not a best-effort callback after a successful removal transaction.

### Large protected datasets

The owner-finalized trusted-group policy resolves the former direct finalization completeness blocker. The canonical application verifies exhaustive pages and all digests; Rules bind the staged manifest, member, revision, receipt and notice but do not independently calculate financial completeness. The member remains active until successful finalization.

1. Create a local capture journal with captureId, target member generation, expected financial revision and operation dependencies.
2. Read protected current heads and allocation rows in bounded pages. Build deterministic chunks locally, verifying integer-paise totals, stable IDs, causal ancestry and payload digests.
3. Write staging chunks under the protection record with state staging and captureId. Staging records are not readable by the removed UID and are not treated as acknowledged protection.
4. Re-read the group root and all protected head metadata. If financialRevision, target membership, relevant operation IDs, or protected digests changed, retain the journal, discard only the staged attempt through its idempotent cancellation path, and restart from the new revision. Do not revoke membership on a stale capture.
5. Finalize in one fenced transaction that verifies the target is still active, the captured revision is still authoritative, all expected chunks exist and their digests match, then changes the manifest to committed, writes member.delete, the root membership/revision update, receipt, cleanup summary and removal notice.
6. Resume after interruption from the capture journal and existing outbox. A crash before finalization leaves the target active and no acknowledgement; a crash after finalization replays by operation ID and digest without duplicate records.
7. If finalization cannot complete because of repeated concurrent mutations, leave the member active with a durable blocked capture state and user-visible retry disposition. Do not force removal or silently discard the staged evidence.

The staged protocol is the minimum necessary protection for large data. It does not add per-mutation history writes and does not permit a stale snapshot to authorize removal.

## Final synchronization sequence

1. On reconnect, the existing scoped removal-notice listener and foreground/reconnect read obtain the committed notice. No global listener or polling loop is added.
2. The application verifies authenticated UID, memberId, membershipGeneration, removalOperationId, protectionId and protectedDigest against the manifest and member state.
3. Shared editing is disabled immediately. Ordinary group reconciliation is not used to grant access.
4. The removed UID reads only its committed manifest and chunks through the protected historical-read path. It does not read later unrelated group heads.
5. The local repository verifies chunk ordering, payload digest, causal/receipt digest, stable attribution, integer-paise conservation, and zero-balance boundary, then persists the records and final-sync journal durably.
6. The Android path presents the protected history to the existing Keep Ledger or Complete Deletion workflows. Keep Ledger detaches personal links; Complete Deletion uses the existing preview, fingerprint, confirmation and deletion journal. Web may retain or remove only its local copy.
7. The acknowledgement transaction verifies the committed manifest digest, complete local verification result supplied by the application, member status removed, UID identity, and no active mutation capability. It writes acknowledgement/current, changes the member status to left, records finalization provenance, updates the cleanup summary, and leaves active memberUIDs unchanged.
8. The operation is idempotent by protectionId, removalOperationId, protectedDigest and UID. Repeated acknowledgements with the same digest succeed as no-ops; a different digest is rejected.
9. A device that reconnects after another device acknowledged sees UID-level left state. If its local protected records are incomplete, it retains a warning and cannot authorize cleanup from that device.

Firestore rules can enforce UID binding, document state, digest equality, operation references, no active membership restoration and immutable chunk state. They cannot independently verify IndexedDB persistence, calculate balances, or inspect arbitrary client-side proof beyond the fields and references supplied in the transaction.

## Financial protection requirements

Canonical application safeguards must be strengthened before final synchronization is enabled:

- Expense update/delete involving a removed or left member must preserve that member's payer total and split total and preserve zero resulting balance.
- Settlement update, confirmation, rejection, reversal, amount change, participant change and deletion involving a removed or left member must be rejected before outbox publication, including soft deletion.
- New expenses and settlements cannot add removed or left participants.
- Protected financial facts cannot change after involuntary removal. An unrelated expense or settlement that has no protected departed-member allocation remains editable under existing policy.
- Re-invitation cannot erase or overwrite the prior membership generation or its protection record.
- Voluntary departure and involuntary removal continue to use canonical zero-balance and synchronization requirements; the Member Protection Record never substitutes for those checks.
- Every accepted mutation preserves integer-paise totals, balance conservation, settlement eligibility, overpayment prevention, receipts, revisions, causal ancestry and outbox idempotency.
- A failed protection or personal-ledger operation cannot partially erase unrelated personal records.
- Personal-ledger callbacks remain Android-only and use existing group-linked identifiers, impact previews, journals and verification.

Firestore rules enforce structural authorization, active editor identity, stable group/member references, revision/receipt fencing, protected-record read scope, acknowledgement UID binding, immutable committed chunks, re-invitation gating, terminal cleanup gating and tombstone retention. Canonical application code remains responsible for balance calculation, paise reconciliation, split semantics, personal-ledger application and local durability.

## Android and Web integration

### Shared repository and hooks

Expected affected locations:

- src/groupExpenseRepository/indexedDbRepository.ts: historical member resolver, local_remove eligibility, expense/settlement mutation guards, protection capture/application, acknowledgement journal and tombstone integration.
- src/groupExpenseRepository/groupDeletion.ts: resumable local purge, finalization barriers, local tombstone and unresolved-operation disposition.
- src/groupExpenseRepository/domain.ts and src/types/groupExpense.ts: protection manifest, chunk, acknowledgement, capture journal, provenance and lifecycle types.
- src/hooks/groupExpenseUiRepository.ts: active viewer versus historical member resolution.
- src/hooks/useGroupExpenses.ts: actor context, departure metadata, Keep Ledger/Complete Deletion orchestration, notice handling and final synchronization.
- src/utils/groupBalanceEngine.ts: departed expense and settlement invariants, integer-paise verification and zero-balance proof.
- src/utils/closedGroupHistory.ts and src/utils/groupPassbookSync.ts: stable historical attribution and personal-ledger transforms.
- src/context/AppContext.tsx and src/context/GroupExpenseContext.tsx: real Android callback wiring and local verification.
- src/components/debts/DeleteGroupModal.tsx, GroupDetailView.tsx and the Web Group Expenses wrappers: local-removal labels, mode-specific errors, incomplete-history warnings and recovery actions.

### Firebase and sync services

Expected affected locations:

- src/services/firebase/groupPublication.ts: atomic/staged protection capture, removal revision fence, durable notice publication, provenance and re-invitation gate.
- src/services/firebase/removalNoticeService.ts: notice schema, foreground/reconnect recovery and acknowledgement status; no permanent global listener.
- src/services/firebase/groupRevisionReconciliation.ts: protected manifest/chunk read path, digest verification, no later unrelated history access and checkpoint isolation.
- src/services/firebase/outboxWorker.ts, groupSyncBridge.ts and manualGroupSync.ts: capture/finalization/ack operation ordering, retry, dependency and idempotency.
- src/services/firebase/cloudGroupDeletion.ts: cleanup-gate verification, Virtual Last Member lease eligibility, resumable cleanup and tombstone preservation.
- src/services/backupGroupReconciliation.ts: missing-cloud distinction, local tombstones, no-republication and future backup restore behavior.
- firestore.rules: protected manifest/chunk reads, immutable committed payloads, acknowledgement transaction, re-invitation and cleanup predicates.
- No Cloud Function or production deployment is part of this specification.

## Phase plan

### 001B.1 — Local Removal and Recovery — IMPLEMENTATION ACCEPTED; PHYSICAL ACCEPTANCE DEFERRED TO 001B.6

Objective and dependencies:

- Correct GE-001 and GE-003 user-action paths using the existing repository, journals, tombstones and personal-ledger callbacks.
- No dependency on the new cloud protection schema for local removal of an already inaccessible group; former-member local removal must work from retained local historical identity.
- Preserve ordinary shared leave and last-member synchronization guards.

Required changes:

- Resolve historical members by stable UID/member slot independent of active status.
- Repair departure actorMemberId, provenance and departed-member metadata.
- Expose local-only recovery after authoritative not_found, with explicit permission/network/terminal distinctions.
- Keep Keep Ledger and Complete Deletion callbacks separate, mode-specific and idempotent.
- Preserve personal-ledger impact previews, linked transaction IDs, debt balances, unrelated records and interruption journals.
- Require explicit discard confirmation for unresolved local operations only in exceptional local removal; show safe operation details, retain consent/original-status diagnostics, and preserve cancellation without mutation.
- Prevent discarded outbox retry, backup restore or publication from recreating a locally purged group; never mark discarded operations synchronized.


Focused tests:

- Empty and settled departed-member local removal on Android and Web-labelled shared contexts.
- GE-001 not_found, permission-denied, revoked membership, terminal and connectivity matrix.
- Pending, leased, rejected, conflicted and dependency-blocked operation handling, including explicit discard warning, cancellation, consent and diagnostic tombstone retention.
- Ordinary shared closure and temporary connectivity continue to reject discard and preserve retry/resolution behavior.
- Keep Ledger and Complete Deletion independently execute real callbacks.
- Journal interruption after preview, personal-ledger application, group purge and tombstone write with idempotent recovery.
- No Android personal-ledger mutation from Web local removal; no republish or false synchronization after discard.

Acceptance:

- An ordinary user can complete safe local removal in both confirmed scenarios.
- Active-member shared closure remains blocked when synchronization is unresolved.
- No local action republishes cloud records, retries or falsely acknowledges explicitly discarded operations.
- Cancellation leaves unresolved records and personal-ledger state unchanged; confirmed discard removes payloads only after journal consent is durable and preserves diagnostics.
- GE-001 and GE-003 evidence is separately recorded.

Rollback boundary and checkpoint:

- Roll back only UI/orchestration and local journal changes; never delete personal or cloud records as rollback.
- Phase 001B.1 implementation acceptance is recorded. Physical Android Keep Ledger and Complete Deletion and authenticated Web acceptance remain deferred to Phase 001B.6.
- Detailed result: [15-task-001b-phase-001b1-result.md](../audits/split-expenses/15-task-001b-phase-001b1-result.md).

### 001B.2 — Historical Financial Protection — OWNER-ACCEPTED IMPLEMENTATION AND EMULATOR VERIFICATION

Objective and scope:

- Protect departed-member expense allocations and settlement facts using the existing canonical client and Firestore transaction.
- Preserve historical slot identity and departure provenance across re-invitation and authenticated claim.
- Keep Member Protection Records, membership generations, automatic final synchronization and Virtual Last Member in their later phases.

Implemented authorization:

- The canonical repository and settlement publisher own paise accounting, settlement eligibility, balance caps, digest and causal-envelope construction, durable outbox delivery and receipt-based idempotency.
- Firestore assigns active-editor authorization and the revision increment to the group root, payload shape and historical financial facts to the settlement head, and predecessor, causal proof and revision binding to the receipt. The same atomic operation still creates the receipt, advances the head and advances the group revision.
- The saved emulator stack and isolated baseline replay establish a genuine 1,000-expression failure in legitimate receipt authorization. The correction removes duplicate editor, participant, provenance and history evaluation from the receipt path.
- The existing collection layout, financial write count and publisher are retained. Expense payer and split allocation protection remains canonical-client enforced.

Verification and checkpoint:

- **22/22 PASS** in independent authenticated loopback fixtures. Legitimate create, update, confirm, reject, reverse and soft delete committed. Eligible participants could transact with a departed member elsewhere in the group.
- Structurally valid protected amount and historical timestamp changes, participant reassignment, new departed-member participation, incomplete atomic writes, stale proof/revision, receipt mismatch and duplicate receipt writes were denied. The harness verified no budget-exhaustion diagnostics and checked cloud and local balances, head and revision state, receipts and outbox acknowledgement.
- Re-invitation and authenticated original-slot claim preserved provenance and financial protection. Earlier focused client evidence remains **18/18 PASS**.
- Detailed diagnosis, invariant ownership, resource analysis and test procedure are in [the Phase 001B.2 result](../audits/split-expenses/16-task-001b-phase-001b2-result.md).
- The owner accepted the Rules correction at implementation and emulator-verification level after 22/22 authenticated scenarios and the 3/3 coverage replay. Exact expression headroom is unmeasured. Production Rules deployment and physical testing retain their own approval gates.

Rollback boundary:

- Retain records, receipts, revisions and outbox history when replacing a Rules artifact.

### 001B.3 — Member Protection Record — PARTIAL; AUTHENTICATED CAPTURE REGRESSION BLOCKED

Final trust decision:

- FinSync Ji is a trusted-group product. The canonical application is authoritative for exhaustive pagination, capture completeness, balance reconciliation, historical protection and digest verification.
- Firebase Rules remain responsible for authentication, active-editor membership, account isolation, structural shape, generation binding, revision fencing, atomic cross-document binding and committed-record immutability. No server-side financial verification cursor or mandatory head sequence was added.

Implemented protocol:

- src/services/firebase/memberProtection.ts reads group heads in deterministic documentId() pages, decodes every expense, verifies every relevant receipt and settlement digest, rejects duplicate/missing/malformed records, computes deterministic protection/causal/zero-balance digests, and stages bounded chunks under the approved memberProtections namespace. Chunk writes use a conservative aggregate byte budget in addition to the 400-write ceiling.
- groupPublication.ts captures before removal, rejects a changed financial revision or replaced staging manifest, then commits manifest, member generation/protection id, group revision/departed-slot index, receipt and account-scoped notice in the existing atomic transaction.
- firestore.rules permits staging only to active editors, allows an active editor to confirm a missing staging manifest before create, hides staging from the target UID, exposes committed records only to the removed UID, makes chunks immutable, binds finalization to the removed member/revision/receipt, and protects indexed departed expense allocations without iterating payer/split maps.
- Membership periods use membershipGeneration and deterministic protectionId; re-invitation increments the generation and clears the active protection binding without rewriting prior provenance. Voluntary group.leave remains on its approved direct path.

Focused verification:

- Authenticated demo-finsync-isolated Auth/Firestore integration: 19/19 PASS on loopback 127.0.0.1:9099/127.0.0.1:8085. This covered publication, access isolation, revision fencing, settlement authorization/overpayment behavior, re-invitation, removal notice, atomic lifecycle removal, terminal cleanup, the existing 60-operation financial workload, and paise reconciliation.
- Group publication regression: 8/8 PASS after correcting the outdated reinvitation assertion to preserve removedAt departure provenance while clearing deletedAt and active binding.
- Expense wire regression: 3/3 PASS; Rules variant regression: 2/2 PASS.
- Repository no-emit type check: existing historical audit-harness diagnostics remain; no new changed-runtime diagnostics were reported.
- Phase 001B.2 authenticated settlement evidence remains owner-accepted at 22/22 PASS plus 3/3 coverage replay and was reused.
- The recorded lifecycle evidence did not prove successful capture/finalization because the prior 19/19 run used the cloud-deletion-disabled denial branch. With the enabled flag, the same authenticated path first failed at the missing-manifest read (L1411); after the narrow missing-document read correction, the standalone capture harness remains BLOCKED at 0/1 on a null-evaluation denial at manifest create (L1417), despite verified manifest data, owner profile and active target member. The compact coverage report reaches the state, manifest, member-existence and member-field branches. Temporary `debug()` probes confirmed authentication/editor evaluations but did not localize the null; a clause-level probe exceeded the Rules ten-local-variable limit. Probes were removed, and no legitimate create/denial pair or A–H result is claimed.
- Physical Android/Web, production deployment and measured production usage remain NOT RUN.

Acceptance:

- Incomplete or interrupted application capture is designed to fail before revocation; this remains unverified until the manifest-create Rules blocker is resolved.
- The trusted-group policy, rather than a server-side completeness proof, resolves the former feasibility blocker.
- No ordinary financial mutation writes protection history; no migration, backfill, dependency, listener, polling loop or paid infrastructure was added.

Rollback boundary and checkpoint:

- Uncommitted staging attempts may be abandoned or retried by operation id. Committed protection records and removal notices are retained for later phases.
- Phase 001B.4 remains on hold pending owner acceptance of this implementation.

### 001B.4 — Automatic Final Synchronization

Objective and dependencies:

- Depend on committed protection records, protected-read rules and 001B.3.
- Automatically deliver protected history, verify local persistence, acknowledge UID and transition removed to left.

Required changes:

- Replace best-effort notice completion with durable committed notice and reconnect recovery.
- Add protected-manifest/chunk reconciliation separate from active group reconciliation.
- Add local digest, receipt, causal, paise and zero-balance verification.
- Add idempotent acknowledgement operation and removed-to-left transition without restoring active access.
- Preserve account-level acknowledgement across devices and warn incomplete secondary devices.
- Distinguish permission denial, missing notice, incomplete protected data, connectivity and quota exhaustion.
- Connect Android Keep Ledger and Complete Deletion to verified historical identity and journal state; Web remains local-only.

Focused tests:

- Reconnect before and after terminal closure.
- Notice delivery interruption and foreground/reconnect retry.
- Partial chunk download, local persistence interruption and resume.
- Duplicate acknowledgement, wrong UID, wrong generation, wrong digest and stale checkpoint.
- Two removed members acknowledge concurrently.
- Two devices for one UID, account switching and obsolete/future backup restore.
- Later unrelated group records are not read or exposed.
- Acknowledgement never occurs with missing protected chunks, unresolved protected outbox operations or incomplete local verification.

Acceptance:

- Removal reconnect automatically reaches committed protected history, durable local persistence, UID-level acknowledgement and removed-to-left.
- No manual acknowledgement control is required.
- No later unrelated financial revisions become visible to the removed UID.
- Owner approval required before 001B.5 begins.

Rollback boundary:

- Disable only final-sync processing for new removals while preserving committed manifests and notices; leave members removed and recoverable. Never downgrade left to active.

### 001B.5 — Virtual Last Member

Objective and dependencies:

- Depend on 001B.4 acknowledgement semantics and 001B.3 immutable records.
- Defer physical cleanup until all eligible removed UIDs are acknowledged, then allow restricted cleanup.

Required changes:

- Allow logical terminal closure while removed members remain offline.
- Maintain cleanupGate eligibility and acknowledged sets, excluding never-claimed invitations.
- Permit only the final acknowledgement UID/account to acquire the existing fenced lease as Virtual Last Member.
- Recheck all acknowledgements, terminal state, fence token, lease expiry and tombstone status before every cleanup batch.
- Delete descendant protected chunks/manifests and group descendants only after the gate passes.
- Preserve compact terminal tombstone, UID history, protection acknowledgement digest and no-republication state.
- Resume after lease expiry or device disconnection without duplicate deletion.

Focused tests:

- Last active closure with zero, one and multiple removed members.
- Offline removed member blocks physical cleanup but not logical closure.
- Final acknowledgement changes gate to eligible.
- Virtual Last Member lease acquisition, renewal, expiry, takeover denial and retry.
- Device disconnect immediately after acknowledgement.
- Invited-only slots do not block cleanup.
- Cleanup quota exhaustion, transient unavailability and partial batch replay.
- Re-invitation blocked before acknowledgement and allowed only after acknowledgement with a new membership generation.
- Terminal tombstone survives cleanup and rejects republication.

Acceptance:

- Physical cleanup never precedes all eligible acknowledgements.
- Virtual Last Member gains cleanup authority only, never active membership.
- Cleanup is resumable, fenced and idempotent.
- Owner approval required before 001B.6 begins.

Rollback boundary:

- Stop cleanup workers and retain the terminal tombstone and remaining descendants. Never roll back by restoring active membership or deleting the tombstone.

### 001B.6 — Integrated Regression and Acceptance Testing

Objective and dependencies:

- Depend on all preceding phases and owner approval for each implemented surface.
- Verify Android and Web shared behavior, Firebase rules, personal-ledger boundaries and resource discipline without repeating completed broad workloads.

Required verification:

- Focused automated repository and utility tests for all six phases.
- Isolated Auth/Firestore emulator tests using explicit demo-* projects and loopback endpoints only.
- Mounted Android and authenticated Web acceptance for actual user actions and callbacks.
- Independent client contexts where synchronization is under test.
- Explicit integer-paise reconciliation after every financial mutation.
- Operation IDs, receipts, revisions, checkpoints, outbox states, journals, protection digests, acknowledgement states and tombstones captured in evidence.
- Negative authorization, concurrency, interruption, duplicate delivery, quota/unavailable and account-switch tests.
- Reuse successful Task 001A fixture, bidirectional and diversity evidence; do not repeat those workloads unless a changed path requires it.

Acceptance:

- GE-001 and GE-003 are fixed through actual mounted user paths.
- GE-002 remains NOT REPRODUCED unless a mounted/instrumented reproduction supplies new evidence.
- Protected history, local personal-ledger operations, terminal cleanup and no-republication satisfy the approved policy.
- Android, Web, emulator, source, and production states are reported separately.
- No production deployment or release claim is made by this task.

Rollback boundary and checkpoint:

- Preserve all pre-correction evidence. Roll back individual phase changes only under owner authorization and without deleting financial history.

## Firebase resource-impact estimate

These are source-derived implementation estimates, not measured consumption.

### Empty involuntary group

- Capture reads: group root, target member and bounded membership/receipt state; no expense or settlement payloads.
- Writes: one manifest with zero chunks, one member/root/receipt lifecycle transaction, one notice, and one acknowledgement later.
- Storage: one small manifest plus acknowledgement until finalization.
- Voluntary departure does not require a protection record.

### Typical protected dataset

For K protected expense/settlement entities:

- Capture reads: current protected heads, allocation rows, settlements and required receipt/causal metadata, approximately O(K) bounded reads plus existing zero-balance verification.
- Writes: one manifest plus ceil(K / chunkCapacity) chunks at involuntary removal, one durable notice in the removal transaction, and one acknowledgement.
- Final sync reads: one notice/status read, one manifest, and ceil(K / chunkCapacity) chunks.
- Routine financial writes: unchanged from the current path; no per-mutation protected-history write.

### Large dataset

- Staged chunk writes: O(K) once per removal capture, with retries only for interrupted or fenced attempts.
- Finalization writes: one fenced lifecycle transaction plus manifest state and existing root/member/receipt changes.
- Read/write limits: choose chunkCapacity below Firestore document size, transaction read/write and batch operation limits; measure actual payload sizes in focused emulator tests.
- A failed staged attempt remains resumable or explicitly cancelled by captureId. It never grants access or marks acknowledgement.

### Multiple removed members and indefinite retention

- Storage and capture writes scale with the sum of each removed member's protected K.
- Retention is indefinite until acknowledgement, so Firebase Spark finite storage and quota limits remain a capacity risk. No unlimited retention claim is permitted.
- Cleanup deletes protected descendants in existing bounded batches after the gate; the tombstone remains.
- Lease renewals and acknowledgement writes are correctness-required lifecycle writes, not routine financial writes.
- Production consumption is NOT MEASURED. Emulator operation counts must not be presented as production usage.

## Failure, concurrency and recovery contract

- Concurrent protected financial mutation versus removal: revision fence retries; removal cannot commit from stale data.
- Interrupted capture: journal and captureId resume; target remains active until committed.
- Interrupted final sync: no acknowledgement; next reconnect resumes from last durable local chunk.
- Duplicate notice or acknowledgement: digest/idempotency key produces no duplicate state.
- Multiple removed members: each protectionId acknowledges independently; cleanup gate waits for all eligible IDs.
- Multiple devices: acknowledgement is UID-level; incomplete secondary device cannot mutate or clean up.
- Account switching: UID and protectionId checks abort the operation; no cross-account application.
- Future backup restore: tombstones and protection state prevent republication; protected data is restored only as local read-only history when authorized.
- Stale checkpoint: authoritative notice/manifest boundary wins; stale local state cannot acknowledge.
- Unresolved offline operations during final synchronization remain durable and block acknowledgement or present explicit safe disposition. Phase 001B.1 exceptional local removal instead uses the approved explicit-discard confirmation and diagnostic tombstone policy. never silently discard or republish.
- Local deletion before finalization: allowed only under approved warning/recovery rules and must not erase cloud acknowledgement responsibility; local tombstone records the unresolved state.
- Lease expiry/disconnection: fenced retry by the acknowledged UID/device; stale lease owner cannot continue.
- Quota or connectivity failure: retain manifests, chunks, notices and journals; retry later; no false left state or cleanup.
- Terminal tombstone: authoritative no-republication barrier retained indefinitely under the approved lifecycle policy.

## Phase dependency and approval gates

1. Owner approves this final specification and authorizes Phase 001B.1.
2. Implement and verify 001B.1; owner reviews actual evidence.
3. Approve and implement 001B.2; owner reviews client/rule protection evidence.
4. Approve and implement 001B.3; owner reviews schema, limits and capture evidence.
5. Approve and implement 001B.4; owner reviews automatic final-sync evidence.
6. Approve and implement 001B.5; owner reviews cleanup and tombstone evidence.
7. Implement 001B.6 as the integrated verification phase; owner accepts the complete result before any production release decision.

No intermediate production deployment, production schema seeding, Firebase rules deployment, Android/Web deployment, commit, or push is authorized by this specification.

## Rollback and compatibility policy

- Clean start removes the need for legacy schema conversion, migration, backfill, mixed-version support and compatibility readers.
- Normal future backup/restore is still required and must respect protection records and tombstones.
- All changes must be additive within the final schema and preserve operation IDs, causal ancestry, receipts, journals and financial records.
- Roll back phase-local code and UI independently; never restore active access by deleting protection state.
- Never clear production data, delete terminal tombstones, or recover by republishing a group.
- If an implemented phase is blocked, leave the safest durable state: active before committed removal, removed before final acknowledgement, terminal before cleanup, and tombstone retained after cleanup.

## Unresolved technical decisions and blockers

The following require owner decision before the corresponding phase starts:

- exact protection chunk capacity after measuring real payload sizes against Firestore limits;
- whether the cleanup summary remains on the group root or uses the lifecycle/cleanupGate document;
- precise rule expression for atomic acknowledgement plus member removed-to-left update;
- whether staged chunks are retained until explicit retry/cancel or cleaned by a bounded client-owned cancellation operation;
- Web presentation of protected read-only history and incomplete-history warning;
- quota/capacity thresholds and operational response for indefinite Spark retention;
- final proof format for localPersistenceDigest without claiming server verification;
- exact UI copy for GE-001 recovery and GE-003 already-departed local removal.

These are implementation decisions within the approved policy, not permission to broaden scope or introduce alternative infrastructure.

## Owner approval required

Approve this phased technical specification and explicitly authorize Phase 001B.1. Until that approval is recorded, Task 001B remains **ON HOLD** and no implementation, test modification, Firebase rule change, production operation, build, deployment, commit or push may begin.
