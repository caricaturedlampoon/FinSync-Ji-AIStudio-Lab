# Final Historical Synchronization and Virtual Last Member Feasibility Audit

**Audit date:** 2026-12-05  
**Policy basis:** owner-finalized [Group Lifecycle Policy](../../GROUP_LIFECYCLE_POLICY.md)  
**Task:** Task 001B — implementation remains **ON HOLD**  
**Scope:** read-only source, rules, architecture, resource, and migration feasibility review  
**Baseline:** main at 62a0112cde8a867dad4f2d7318f150457b7ff125

## Executive verdict

The finalized policy is **partially feasible** within the existing architecture, but it is not implementable by wiring together the current paths alone.

The existing design provides useful foundations:

- durable group IndexedDB records and outbox operations;
- operation IDs, causal ancestry, receipts, revisions, and checkpoints;
- active-member authorization and strict Firestore rules;
- user-scoped removal notices;
- resumable local deletion journals and account-scoped tombstones;
- terminal cleanup leases and fenced cleanup;
- explicit found/not_found/permission-denied/network-error cloud classification; and
- Android personal-ledger callbacks isolated from the shared Web workspace.

The central feasibility blocker is historical authorization and retention. The current implementation:

- removes a removed UID from group memberUIDs;
- permits group reads only to active participants or terminal participants;
- uses current entity heads plus receipt metadata rather than immutable per-revision financial snapshots;
- does not implement a removed-to-left acknowledgement operation; and
- explicitly allows terminal cleanup without waiting for removed/departed acknowledgements.

Therefore:

- automatic final historical synchronization is **UNSUPPORTED as currently implemented**;
- exact revision-bounded historical access is **UNSUPPORTED as currently implemented**;
- Virtual Last Member cleanup is **PARTIALLY SUPPORTED at the lease primitive, UNSUPPORTED at the policy gate**;
- local removal/recovery is **PARTIALLY SUPPORTED**, with GE-001 and GE-003 still confirmed;
- the policy is feasible only with a narrow historical-retention/authorization extension, a final-acknowledgement protocol, cleanup gating, and migration/backfill rules.

No application or Firebase rule changes were made.

## Classification summary

| Finalized requirement | Classification | Evidence |
|---|---|---|
| Voluntary departure requires zero balance and required sync | PARTIALLY SUPPORTED | useGroupExpenses.ts: leaveGroup; cloudGroupDeletion.ts: verifyServerGroupFinancialZero and assertNoPendingLocalMutationsForCloudDeletion; existing service evidence |
| No artificial settlement for departure | SUPPORTED | financial zero verification checks canonical balance; no settlement is manufactured by departure path |
| Authorized removal requires target zero balance and sync | SUPPORTED at source/rules level | useGroupExpenses.ts: removeMemberFromGroup; groupPublication.ts: beforeMembershipWrite; firestore.rules: memberDepartureGroupUpdate and authorizedReceipt |
| pending/active/removed/left semantics | PARTIALLY SUPPORTED | domain and rules contain pending/active/removed/left, but removed-to-left final acknowledgement is absent |
| Preserve original provenance | PARTIALLY SUPPORTED | member operation IDs, timestamps, receipts and activity exist; getActorContext omits actorMemberId |
| Removed members hidden from active roster | SUPPORTED | indexedDbRepository.ts: evaluateGroupDeletionEligibility/listing; groupExpenseUiRepository.ts: active-only filtering |
| Historical identity retained | SUPPORTED locally / PARTIALLY SUPPORTED end-to-end | retained member slots and historical records exist; Keep Ledger resolver is active-only, causing GE-003 |
| Automatic removal notice | PARTIALLY SUPPORTED | removalNoticeService.ts:27-40 writes notice; groupPublication.ts:420-438 invokes it after commit and catches failure |
| Automatic download through removal boundary | UNSUPPORTED | groupRevisionReconciliation.ts:107-115 rejects non-member UIDs; current rules deny nonterminal removed-member reads |
| Exclude later revisions | UNSUPPORTED | no immutable historical financial snapshot or rules-enforced boundary was found |
| Verify and persist final history | PARTIALLY SUPPORTED | ordinary active reconciliation verifies receipt range/checkpoint; removed-member path is not eligible |
| Automatic removed-to-left acknowledgement | UNSUPPORTED | firestore.rules: memberLeaveSlotUpdate only allows active self departure; no final-sync acknowledgement path exists |
| Interrupted final sync recovery | PARTIALLY SUPPORTED | existing reconciliation/checkpoint/journal primitives are reusable, but no removed-member final-sync state exists |
| Last active member logical closure while removed members are offline | SUPPORTED | cloudGroupDeletion.ts and firestore.rules last-member terminal closure |
| Physical cleanup waits for removed acknowledgements | UNSUPPORTED | executeTerminalGroupCloudCleanup explicitly does not wait for offline removed/departed members |
| Virtual Last Member restricted cleanup | PARTIALLY SUPPORTED | existing terminal participant and cleanup lease include departed/deleted UIDs, but no acknowledgement gate |
| Indefinite retention until acknowledgement | UNSUPPORTED | current cleanup purges descendants; no indefinite retention state or historical archive exists |
| Invited-only members do not block | SUPPORTED by policy shape / NOT ESTABLISHED in cleanup gate | pending slots are excluded from authenticated UIDs, but no new finalization gate exists |
| Same-UID multi-device acknowledgement | UNSUPPORTED | no account-level final-sync acknowledgement record or device convergence rule |
| Re-invitation waits for final sync | UNSUPPORTED | rules permit reinvitation of removed/left slots without a final-sync acknowledgement |
| Former-member local removal without active membership | PARTIALLY SUPPORTED | repository returns local_remove; shared Keep Ledger fails active-only resolver (GE-003) |
| Android Keep Ledger | PARTIALLY SUPPORTED | AppContext detach callback and deletion journal exist; former-member mounted path fails before callback |
| Android Complete Deletion | PARTIALLY SUPPORTED | real preview/removal callbacks exist; owner evidence proves preview, not independent execution attribution |
| Web local removal without Android ledger mutation | PARTIALLY SUPPORTED | shared local group path exists; Web personal-ledger boundary requires explicit UI semantics |
| Missing-cloud not_found recovery | PARTIALLY SUPPORTED | backupGroupReconciliation.ts:113-143, 214-318 distinguishes outcomes and prevents republication; normal UI route is GE-001 |
| Durable unresolved mutation disposition | PARTIALLY SUPPORTED | outbox/conflict records and journals persist; user disposition and no-republication contract are not fully orchestrated |
| GE-001 classification | CONFIRMED DEFECT | preserved Task 001A evidence |
| GE-002 classification | NOT REPRODUCED | eight service-level scenarios pass; mounted orchestration unverified |
| GE-003 classification | CONFIRMED DEFECT | preserved Android evidence and source trace |

## 1. Source-to-policy traceability

| Source location | Actual behavior | Policy consequence |
|---|---|---|
| src/hooks/useGroupExpenses.ts:300-309 | getActorContext supplies UID/device/uploader but no actorMemberId | Provenance cannot reliably preserve the actor’s stable member slot |
| src/hooks/useGroupExpenses.ts:1090-1155 | deleteGroupWithModeFn invokes executeSequencedGroupClosure; Keep Ledger resolves getGroupViewerMember before personal callback | Former departed member fails before ledger mutation; GE-003 |
| src/hooks/useGroupExpenses.ts:1199-1260 | leaveGroup/removeMemberFromGroup call prepareSharedMemberChange, repository mutation, and sync | Existing shared departure/removal guard is the correct active-member boundary |
| src/hooks/groupExpenseUiRepository.ts:34-42 | getGroupViewerMember filters members to status active | Historical local removal cannot use this resolver |
| src/groupExpenseRepository/indexedDbRepository.ts:2823 onward | evaluateGroupDeletionEligibility distinguishes local_remove from leave/terminal_close and retains historical slots | Local state model exists, but final-sync sufficiency is not represented |
| src/groupExpenseRepository/indexedDbRepository.ts:3030-3110 | removeMember and leaveGroup create durable member operations; leave requires active status | No removed-to-left operation is available |
| src/groupExpenseRepository/groupDeletion.ts:127-245 | durable journal stages personal-ledger application, purge, verification, and completion; supports crash resume | Strong local idempotency foundation |
| src/groupExpenseRepository/groupDeletion.ts:349-520 | sequenced closure requires sync/ack for ordinary leave and terminal closure | Correct for active closure; too strict/incorrectly routed for authorized former-member local removal |
| src/services/firebase/removalNoticeService.ts:27-84 | user-scoped notice setDoc, onSnapshot, and user dismissal | Notice is private and bounded, but publication is best effort and dismissal removes evidence |
| src/services/firebase/groupPublication.ts:329-438 | membership publication runs financial revision transaction, writes member/root/receipt, then posts notice after commit with catch | Core removal is transactional; notice is not part of durable operation acknowledgement |
| src/services/firebase/groupPublication.ts:537-570 | member.delete writes removed head and removes UID from active group membership; member.reinvite can restore pending slot | Removal provenance exists; final acknowledgement and re-invite gate do not |
| src/services/firebase/groupRevisionReconciliation.ts:86-104 | receipt range identifies affected current heads and checks contiguous revisions | Metadata can detect missing revision numbers but does not retain historical payloads |
| src/services/firebase/groupRevisionReconciliation.ts:107-121 | readServerRevision rejects closed groups and any UID absent from memberUIDs | Removed members cannot use ordinary reconciliation |
| src/services/firebase/groupRevisionReconciliation.ts:135-180 | active reconciliation reads receipts/current heads, falls back to full current collection recovery, verifies revision stability, writes local checkpoint | Reusable mechanics, but not a bounded historical reader |
| src/services/firebase/cloudGroupDeletion.ts:363-382 | collectAuthorizedCleanupUIDs includes deleted, departed, active, terminatedBy, and createdBy UIDs | Existing lease authorization can recognize former UIDs after terminal closure |
| src/services/firebase/cloudGroupDeletion.ts:400-477 | acquire/renew/release cleanup lease is transactional and fenced | Suitable primitive for Virtual Last Member after a new acknowledgement gate |
| src/services/firebase/cloudGroupDeletion.ts:540-760 | terminal cleanup purges descendants, invitations, credentials, and indexes; comments state it never waits for offline removed/departed members | Direct contradiction of finalized retention policy |
| src/services/backupGroupReconciliation.ts:12-20 | lifecycle and cloud-result discriminated unions | Correct classification foundation |
| src/services/backupGroupReconciliation.ts:113-143 | getDocFromServer distinguishes found/not_found/permission_denied/network_error | Supports GE-001 authority ladder |
| src/services/backupGroupReconciliation.ts:214-318 | tombstones remain purged; not_found cleans index; denial/network defer; terminal state locks local history | No final-sync or virtual-member gate |
| firestore.rules:105-145 | terminal participants include member/deleted/departed/terminated/created UIDs; nonterminal participants require active memberUID | Terminal former-member reads are possible only after closure; nonterminal final sync is denied |
| firestore.rules:666-688 | departure/removal root update requires receipt, financial revision, active source, and target status | Strong membership mutation authorization |
| firestore.rules:760-858 | last-member terminal closure and terminal tombstone compaction | Closure is immediate; no removed-ack requirement |
| firestore.rules:1170-1265 | member left transition requires active self and group.leave receipt | Cannot atomically transition removed to left |
| firestore.rules:1306-1510 | members/expenses/settlements/activity/receipts/changeLog reads require active participant or terminal participant | No revision-bounded removed-member read boundary |
| firestore.rules:1580-1640 | removal notice is user-readable and organizer-writable only after committed member.delete | Notice security is scoped, but its write is post-commit best effort |

## 2. Membership and terminal state machines

### Membership

\`\`\`mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Active: authenticated claim
    Active --> Left: voluntary leave + zero balance + required sync acknowledged
    Active --> Removed: authorized removal + target zero balance + required sync
    Removed --> Removed: reconnect, notice received, final sync incomplete
    Removed --> Left: complete bounded historical sync + durable ack
    Left --> Pending: eligible re-invitation after final ack
    Pending --> Active: new authenticated claim
    Removed --> LocalArchive: user archives local history
    Left --> LocalArchive: user archives local history
    Removed --> LocalPurge: user removes local copy
    Left --> LocalPurge: user removes local copy
\`\`\`

The current implementation supports Pending, Active, Removed, and local historical states. It does not support the Removed-to-Left transition.

### Terminal closure and Virtual Last Member

\`\`\`mermaid
flowchart TD
    A[Last active member] --> B[Final active-member synchronization and confirmation]
    B --> C[Logical terminal closure]
    C --> D[Root terminal tombstone; active writes revoked]
    D --> E{All eligible removed UIDs acknowledged?}
    E -->|No| F[Retain required historical descendants indefinitely]
    F --> G[Removed member reconnects]
    G --> H[Bounded final historical sync]
    H --> I[Idempotent UID-level acknowledgement]
    I --> E
    E -->|Yes| J[Eligible acknowledged former member may acquire fenced cleanup lease]
    J --> K[Virtual Last Member cleanup]
    K --> L[Immutable terminal tombstone retained; no republication]
\`\`\`

Current source implements A–D and lease mechanics at J–L but skips E–I.

## 3. Removal notice feasibility

### What exists

The notice service writes one document at:

- users/{removedUid}/removalNotices/{groupId};

and subscribes to the authenticated user’s own notice collection. Firestore rules allow the removed user to read their own notice and allow a group member to write only when the member document is already removed, the UID is in departedMemberUIDs, the UID is no longer active, and a matching member.delete receipt exists.

This is correctly scoped and does not expose user directories.

### Reliability finding

The notice write is not durable with the membership operation:

- groupPublication.ts commits member/root/receipt first;
- it then calls publishMemberRemovalNotice;
- notice publication is caught and ignored;
- there is no outbox operation, retry record, or acknowledgement dependency for the notice;
- the removed user cannot use ordinary nonterminal group reads after active membership is revoked.

Therefore the notice mechanism is **PARTIALLY SUPPORTED**, not reliable enough for the finalized automatic workflow. An interrupted publication can leave the committed removal without a notice. The removal itself remains durable and retryable through the operation receipt, but the user notification/final-sync trigger does not.

### Minimum correction

Keep the user-scoped notice document, but make notice delivery derivable and retryable from durable committed removal state. A safe design is:

- retain a removal-notice delivery marker or idempotent retry task keyed by groupId/memberId/removalOperationId;
- retry on reconnect/startup for the removed UID;
- do not make core membership commit depend on an email or UI listener;
- do not delete the notice as the only record of removal;
- use the committed removal record, not a transient callback, to initiate final sync.

## 4. Historical content and revision-boundary feasibility

### Existing capability

The current revision model supplies:

- a monotonic group financialRevision;
- one operation receipt per committed operation;
- entity IDs and entity types affected by a revision;
- causal parent/ancestor operation IDs;
- current entity heads with revision, payload hash, and causal proof;
- local checkpoints;
- full-recovery fallback when the receipt range is incomplete; and
- post-read revision stability verification.

This is sufficient for active clients to converge on the latest authorized state.

### Missing capability

It is not sufficient for exact final historical synchronization. Receipts and causal hashes prove relationships and identify affected current heads, but the audited source does not establish an immutable payload for every historical financial revision. Current entity documents are mutable heads:

- an expense edit replaces the head;
- an expense deletion leaves a deleted head;
- a settlement update replaces the head;
- current collection reads do not reconstruct the prior payload at a removal boundary.

Consequently, a removed member cannot safely request “all records up to removal revision” from current heads alone. A later edit or deletion could either destroy the earlier content or expose a later state. The existing rules have no condition comparing a removed user’s read to a requested financial revision.

Classification: **UNSUPPORTED as currently implemented**.

### Required historical mechanism

A minimal feasible extension must retain immutable, revision-addressable financial history until all eligible removed UIDs acknowledge. Acceptable designs within the existing architecture include:

1. an append-only per-group financial history collection keyed by financial revision and operation ID; or
2. an extension of the existing changeLog only if every financial mutation already writes a complete, integrity-protected payload/operation envelope and the retention/authorization rules can serve it.

The audit did not establish that the current changeLog is populated with complete historical payloads. It must not be assumed to provide reconstruction.

Each retained historical record needs:

- group ID, entity type, entity ID, operation ID, financial revision;
- immutable operation/payload digest and causal ancestry;
- complete authorized financial payload or a verifiable immutable reference;
- removal-boundary visibility metadata;
- retention/acknowledgement state; and
- no client-controlled ability to rewrite or advance the boundary.

## 5. Firestore security and authorization feasibility

### Current security strengths

Current rules correctly enforce:

- Google-authenticated identity and completed shared registration;
- active memberUID membership for normal group reads and writes;
- receipt/revision proof for departure/removal and financial mutations;
- terminal participant access after terminal closure;
- user-scoped removal notice reads;
- lease/fence requirements for terminal cleanup;
- immutable terminal tombstone compaction; and
- no ordinary root deletion.

### Security blockers

The finalized policy cannot be implemented by simply adding removed UIDs to isGroupParticipant. That would:

- restore broad reads to the current group;
- risk exposing post-removal revisions;
- potentially re-enable paths that assume active membership; and
- weaken the trusted-group boundary.

A separate historical access predicate is required. It must authorize only:

- the authenticated UID bound to a removed slot;
- a specific group in removed/terminal lifecycle;
- immutable history records at revisions no later than that member’s removal boundary;
- reads required for final synchronization; and
- the acknowledgement write for that UID.

Rules must reject:

- current-head reads outside the historical boundary;
- writes to expenses, settlements, members, invitations, and group roots;
- acknowledgement with a boundary greater than the committed removal boundary;
- acknowledgement without complete historical-range evidence; and
- cleanup before every eligible removed UID has an acknowledged boundary.

Firestore Rules cannot calculate the complete range or verify all historical payload semantics alone. The client can verify digests and contiguous revisions, but rule authorization must constrain the records and acknowledgement fields. If a secure boundary cannot be expressed with the available schema and rules, a server-trusted intermediary would be required; adding such infrastructure is outside this task and is not currently approved.

## 6. Removed-to-left acknowledgement feasibility

### Current state

Current member left transition rules require:

- active group membership;
- active status before the write;
- the authenticated UID equal to the member UID;
- a group.leave receipt; and
- a simultaneous root membership update.

A removed member cannot use this path because it is no longer active and the operation type is group.leave.

### Minimum feasible protocol

A separate final-sync acknowledgement operation is required. It should be:

- keyed by groupId, memberId, UID, and removalOperationId;
- idempotent on repeated delivery;
- accepted only after the historical range is complete and locally durable;
- limited to the removed UID;
- allowed to update only the removed member’s status/provenance and a final-sync acknowledgement record;
- atomically bound to the removal boundary and operation receipt;
- safe to retry after crash; and
- monotonic, so a lower or conflicting boundary cannot overwrite a higher valid acknowledgement.

The member status transition and acknowledgement record should commit atomically, or the member status should be derived from the acknowledgement record so a crash cannot produce a false left state. Local checkpoint persistence must occur before the acknowledgement write. If the acknowledgement write succeeds but local UI update fails, reconnect must read the committed acknowledgement idempotently.

Classification: **UNSUPPORTED currently; feasible with a new rules/schema/protocol extension**.

## 7. Virtual Last Member feasibility

### Existing reusable primitive

The terminal cleanup lease is transactional, expiring, fenced, renewable, and authorized for UIDs in deletedMemberUIDs, departedMemberUIDs, active memberUIDs, terminatedBy, or createdBy. This means a former UID can already be recognized as a terminal participant and can potentially acquire a lease after logical closure.

### Current incompatibility

The cleanup implementation:

- acquires a lease;
- deletes group descendants, invitations, credentials, and indexes; and
- compacts the root,

without checking final-sync acknowledgements. Its source comment explicitly says cleanup does not wait for offline removed/departed members.

This conflicts with the finalized policy and would destroy the history needed by a later removed member.

### Feasible adaptation

Reuse the existing lease, but add a pre-cleanup gate:

- determine eligible removed UIDs from authoritative member/departure records;
- exclude never-claimed pending invitation slots;
- require one valid final acknowledgement for each eligible UID;
- permit any acknowledged removed UID to acquire the lease;
- re-check the acknowledgement set and root revision inside the cleanup transaction;
- retain the lease/fence protection and immutable terminal tombstone;
- make cleanup idempotent when multiple acknowledgements race; and
- reject cleanup if a new eligible removed UID appears or an acknowledgement is incomplete.

The “Virtual Last Member” is therefore technically feasible without restoring active membership, but only after historical retention and acknowledgement schema/rules exist.

## 8. Concurrency, interruption, account, and backup scenarios

| Scenario | Current behavior | Final-policy result | Required change |
|---|---|---|---|
| Removal publication interrupted before acknowledgement | Durable outbox/receipt can retry core removal; notice post-commit can be lost | Removed user must reconnect and automatically discover status | Durable notice derivation/retry from committed removal |
| Notice write fails after member removal | Error is swallowed; no durable notice retry | Must not prevent final sync trigger | Notice delivery marker/retry |
| Removed user reconnects while group active | Root/member/expense reads denied because UID is absent from memberUIDs | Must read bounded historical records only | New historical-read rules and immutable history |
| Removed user reconnects after terminal closure | Terminal participant predicate permits access, but ordinary revision sync rejects terminal group | Must read retained history up to boundary | Terminal historical sync path |
| Later expense edit before removed user reconnects | Current head replaces old payload; receipt identifies operation but does not reconstruct old value | Later revision must remain invisible | Immutable revision history |
| Later expense deletion | Current deleted head may omit the prior payload | Removed user must receive pre-boundary state | Historical snapshots/tombstones |
| Two removed members acknowledge concurrently | No current acknowledgement state or gate | Both must be recorded; cleanup waits for both | Per-UID ack records and transactional set check |
| Final removed member acknowledges while cleanup starts | Current cleanup can race and purge history | Final ack and cleanup gate must serialize | Transactional ack/cleanup boundary and fence |
| Same UID on multiple devices | No shared final-sync acknowledgement | One successful device is sufficient; other warns | UID-keyed acknowledgement, device metadata optional |
| Account switching during sync | Active UID checks exist in reconciliation; task becomes ineligible on UID change | No cross-account ack or ledger mutation | Bind every task/journal/ack to UID/accountKey |
| Re-invitation before final sync | Current rules allow reinvite of removed/left slot | Must be rejected | Rule gate on final acknowledgement |
| Obsolete backup before final ack | Tombstone/terminal classification prevents some resurrection, but no retained-history rule | Backup must not erase finalization responsibility or republish | Persist lifecycle/ack state in backup metadata and recovery journal |
| Unresolved offline financial mutation | Outbox/conflict records persist; normal shared closure blocks | Must remain durable and require explicit disposition; never republish | Finalization disposition state and local UI |
| Group root physically missing | Backup reconciliation distinguishes not_found and cleans index without publish | User local recovery allowed with warning | GE-001 user orchestration |
| Former-member Keep Ledger | Active-only resolver fails before callback | Historical resolver required | GE-003 correction |
| Web local removal | Shared group path exists; personal ledger is Android-local | Web must not claim Android ledger mutation | Explicit Web-local mode/wording |

## 9. Firebase Spark resource-impact assessment

No production consumption was measured. The following are source-derived operation estimates, not billing measurements.

### Existing active incremental reconciliation

For one active client/group with a known checkpoint:

- 1 server root read;
- 1 operation-receipt range query;
- 1 current-head read per affected member/expense/settlement entity;
- additional receipt reads when causal proofs are not in the range cache;
- 0 synchronization-only cloud writes; and
- local checkpoint persistence only.

If the receipt range is incomplete, the fallback performs:

- 1 root read;
- 1 query each for members, expenses, and settlements;
- 1 current-head read per returned entity as records are applied; and
- local checkpoint persistence.

### Current removal notice

Per involuntary removal, the committed membership transaction writes the normal group/member/receipt records and the post-commit notice adds approximately:

- 1 user-scoped removal-notice document write.

The notice listener reads the authenticated user’s notice collection and receives document changes. This is bounded by notice count and is not a permanent group-wide listener.

### Proposed final synchronization

For one removed UID, assuming retained immutable history:

- 1 authoritative root/terminal-state read;
- 1 removal-boundary/member metadata read;
- 1 historical range query;
- H immutable history document reads, where H is the number of retained revisions/records up to the boundary;
- any required causal proof reads not already returned;
- 1 idempotent UID-level final acknowledgement write; and
- 0 writes to ordinary financial heads.

For repeated retries after a durable local checkpoint, the range is reduced to missing records only. A successful second device should perform at most a small acknowledgement read/write check and need not duplicate the full download if its local repository already has the history; the policy still requires that device to verify its own local persistence before relying on the shared UID acknowledgement.

### Proposed retention growth

If one immutable history document is retained per financial mutation:

- incremental cloud writes: approximately +1 document write per financial mutation, preferably in the same transaction/batch as the existing head/receipt write;
- incremental storage: O(R × average immutable payload size), where R is retained financial revisions;
- final-sync reads: O(H) for the member’s boundary, with H ≤ R;
- acknowledgement writes: 1 per eligible UID, not per device;
- cleanup work: existing descendant/index delete batches, delayed until all eligible UIDs acknowledge.

If the current changeLog already contains complete immutable payload envelopes, the extra history-write cost may be zero, but that was not established by this audit and must not be assumed.

### Spark feasibility

Indefinite retention is technically possible only as a policy and capacity commitment, not as a free guarantee. Storage and reads grow with unreconnected removed members and ongoing group activity. The current Spark resource policy requires:

- no polling;
- no permanent group listeners for final sync;
- reconnect/foreground-triggered bounded work;
- revision and receipt reuse;
- cleanup batching under existing limits;
- no redundant writes; and
- monitoring/owner policy for storage growth even though there is no fixed expiry.

Production cost and quota safety are **NOT ESTABLISHED** without measured workload data and a documented retention-capacity model. No production operation was performed.

## 10. Minimum architectural changes

The smallest evidence-supported design change is:

1. **Immutable historical record path**
   - Extend existing changeLog only if it is proven to contain complete immutable financial payloads and causal proofs.
   - Otherwise add a narrowly scoped retained-history subcollection under each group.
   - Preserve historical records through terminal closure until all eligible removed UIDs acknowledge.
   - Add immutable removal-boundary metadata.

2. **Final-sync acknowledgement record**
   - Add one UID-keyed acknowledgement record per group/member/removal operation.
   - Store removal boundary, highest verified revision, receipt-range digest, completion time, and acknowledgement operation ID.
   - Make it idempotent and monotonic.
   - Bind it to the authenticated UID and stable member ID.

3. **Historical rules**
   - Permit removed/terminal participants to read only immutable history through their boundary.
   - Deny current-head and post-boundary reads.
   - Permit only the removed UID’s acknowledgement write.
   - Prevent acknowledgement or cleanup from being forged by active members or other former UIDs.

4. **Removed-to-left protocol**
   - Add a dedicated final-sync operation/rules path.
   - Atomically or derivationally transition removed to left after verified acknowledgement.
   - Preserve original removal provenance.

5. **Cleanup gate**
   - Reuse terminal cleanup lease/fence.
   - Require all eligible removed UIDs acknowledged inside the cleanup transaction.
   - Exclude never-claimed invited-only slots.
   - Let any acknowledged former UID facilitate cleanup without active membership.
   - Retain the compact terminal tombstone permanently.

6. **Notice recovery**
   - Make removal notice delivery/reconciliation derive from committed removal state and retry idempotently.
   - Keep notices user-scoped and do not use them as the only historical source.

7. **Task001B local corrections**
   - Historical resolver for GE-003;
   - missing-cloud recovery orchestration for GE-001;
   - explicit unresolved-operation disposition;
   - Web-local removal semantics;
   - correct labels and mode-specific errors.

### Required separate approvals

Before implementation, owner approval is required for:

- Firestore rules changes;
- retained-history schema/changeLog extension;
- migration/backfill for existing groups and removal operations;
- terminal cleanup gating;
- final-sync acknowledgement semantics;
- indefinite-retention capacity and operational policy; and
- Web behavior for personal-ledger modes.

No parallel repository, outbox, sync engine, privileged credential, Cloud Function, or permanent listener is proposed.

## 11. Proposed Task 001B revisions

Task 001B should be revised before implementation to add:

### GE-001

- server-authoritative not_found route through the actual UI;
- explicit unresolved-operation disposition and durable warning;
- account-scoped tombstone metadata including lifecycle/ack responsibility;
- no republication during retry, backup restoration, or account switching.

### GE-003

- historical member resolver independent of active membership;
- actorMemberId and original departure provenance;
- separate Keep Ledger and Complete Deletion preconditions/errors;
- failure atomicity for personal-ledger operations;
- incomplete-history warning and Web-local semantics.

### New final historical synchronization workstream

- removal-notice recovery from committed removal state;
- immutable revision-bounded history;
- removed-to-left acknowledgement;
- secure historical-read rules;
- interruption/idempotency protocol;
- multi-member and multi-device acknowledgement;
- re-invitation gate;
- terminal cleanup gate and Virtual Last Member lease use;
- indefinite-retention migration/backfill.

GE-002 remains NOT REPRODUCED and must not be changed without new evidence.

## 12. Focused regression requirements

Do not repeat the completed Task 001A workloads. Add focused tests only after owner approval:

1. active member voluntary departure with zero balance and no settlement record;
2. authorized zero-balance removal and durable original provenance;
3. removal notice failure followed by reconnect and automatic notice/status recovery;
4. removed member reconnect before terminal closure;
5. removed member reconnect after terminal closure;
6. expense edit and deletion after removal, proving post-boundary records are not exposed;
7. incomplete receipt range and interrupted history download;
8. atomic/idempotent removed-to-left acknowledgement;
9. two removed members acknowledging concurrently;
10. same UID on two devices, with one successful acknowledgement;
11. re-invitation blocked before final acknowledgement and allowed after it;
12. last active member closure while removed members are offline;
13. Virtual Last Member cleanup after final acknowledgement;
14. cleanup race with a late acknowledgement;
15. invited-only never-claimed slots excluded from cleanup gate;
16. account switching during final sync;
17. obsolete backup restore before and after acknowledgement;
18. pending/rejected/conflicted offline mutation disposition;
19. GE-001 UI local recovery for authoritative not_found;
20. GE-003 Android Keep Ledger and Complete Deletion;
21. Web local removal with proof that Android personal records are untouched;
22. terminal tombstone and no-republication after cleanup.

## 13. Superseding reassessment — member-specific final synchronization

The owner has narrowed the final-synchronization objective: protect and deliver the removed member's own financial history, not every historical revision of unrelated group records. The earlier conclusion that a complete immutable copy of all group revisions is required is therefore superseded. The earlier evidence remains retained; this section is the authoritative revised assessment.

### 13.1 Existing protection traced to source

| Protected property | Current evidence | Classification |
|---|---|---|
| Departed payer amount and split allocation during local expense edit/delete | src/utils/groupBalanceEngine.ts:470-535 defines validateHistoricalDepartedMemberInvariant; src/groupExpenseRepository/indexedDbRepository.ts:5442-5594 applies it to local historical expense replacement and soft deletion. It compares departed-member payer/split sums and requires resulting balance zero. | **PARTIALLY SUPPORTED** — canonical local path only |
| Historical member attribution on remote expense ingestion | indexedDbRepository.ts:5390-5450 checks causal member operation history and receipt-backed membership provenance. | **PARTIALLY SUPPORTED** — attribution proof, not immutable financial content |
| New expense participation after departure | Local expense validation rejects removed/left participants except the explicit historical-ingestion path; active actor checks remain. | **PARTIALLY SUPPORTED** — no equivalent row-level Firestore semantic rule |
| New settlement participation after departure | indexedDbRepository.ts:5260-5310 rejects non-deleted settlements whose payer or receiver is removed/left and requires an active actor. | **PARTIALLY SUPPORTED** |
| Settlement amount/status/reversal protection | indexedDbRepository.ts:3340-3425 does not call validateHistoricalDepartedMemberInvariant; deleteSettlement uses generic soft deletion. The commit barrier blocks many active-party updates, but deletion has no departed-allocation-specific preflight. | **PARTIALLY SUPPORTED**, with a confirmed gap for complete member-specific protection |
| Firestore expense allocation immutability | firestore.rules:430-550 validates revisions, receipts, causal structure, and active editor authorization. It does not compare nested payer/split allocations for departed member IDs. | **UNSUPPORTED at rules level** |
| Firestore settlement immutability | firestore.rules:1405-1468 requires structural settlement provenance and receipt/revision checks; payer/receiver IDs are group members, but no departed-member allocation/status invariant is enforced. Nonterminal deletes are structurally restricted to terminal cleanup, but updates have no member-specific immutability test. | **UNSUPPORTED at rules semantic level** |
| Zero balance after removal | Canonical removal/closure paths calculate and verify zero balance before membership termination; the expense invariant also checks a zero resulting balance. | **PARTIALLY SUPPORTED** — not a general post-removal cloud invariant and not applied to all settlement mutations |
| Loss of protection on re-invitation | firestore.rules allows member.reinvite for removed/left slots and the active re-invite transition has no final-acknowledgement predicate. | **UNSUPPORTED** against the approved policy |
| Complete record immutability | Current expenses and settlements are mutable revisioned heads; deletions leave deleted heads. | **UNSUPPORTED and not required by the narrowed policy** |
| Historical identity versus active authorization | Stable member IDs remain in local/group records; active-only membership checks gate current writes. | **SUPPORTED in principle; final-sync access is not implemented** |

The current code therefore protects individual expense allocations in one canonical local path, but it does not establish end-to-end immutable protection. A client-side invariant is not a Firestore security rule. The trusted-group policy and accepted modified-client limitation remain applicable, but this gap must not be described as server-enforced historical protection.

### 13.2 Sufficiency of current heads, IDs, receipts, and revisions

Current heads, stable member IDs, receipts, causal ancestry, and financial revisions are sufficient to identify the protected entity set and prove that a removal operation was committed. They are not sufficient by themselves to guarantee final synchronization after the protected head is later edited or deleted:

- receipts identify affected entity IDs and revision continuity, but the audited receipt path does not retain a complete immutable payload for each prior state;
- current expense and settlement heads contain only the latest state, including a deletion head;
- a later active-member edit can change or remove the protected payer/split or settlement facts before the removed UID reconnects;
- current nonterminal rules revoke the removed UID's ordinary group reads, while current terminal-participant rules can expose current descendants without a member-specific historical boundary;
- there is no removed-to-left acknowledgement record or revision-bounded historical read rule.

Verdict: **member-specific final synchronization is PARTIALLY SUPPORTED, not technically sufficient as currently implemented**. It becomes sufficient with the minimum protected-data retention and authorization changes below; a full append-only copy of every unrelated group revision is not required.

### 13.3 Minimum necessary architecture

Prefer one member-specific immutable protection record created at committed removal, using the existing group repository, publication transaction, receipts, revisions, journals, tombstones, and cleanup lease. The record should contain:

- group ID, stable member ID, removed UID, removal operation ID and committed financial boundary;
- original voluntary/involuntary provenance and the member-slot digest;
- each protected expense's stable ID, date/title/amount context, removed member payer amount, removed member split amount, required allocation context, and a canonical payload digest;
- each protected settlement's stable ID, payer/receiver IDs, amount, classification, status and reversal/provenance facts;
- the zero-balance proof inputs or digest needed to verify the removal boundary;
- receipt IDs, causal parent/ancestor digests, schema version and capture timestamp;
- acknowledgement status, acknowledged UID/device metadata, and cleanup eligibility.

Use one document only when the protected set fits the Firestore document limit. Otherwise use one manifest plus bounded immutable chunks or protected entity documents. This is still the existing Firestore/IndexedDB model, not a parallel repository or synchronization engine.

The minimum required cloud changes are:

1. durable, retryable notice derivation from committed removal state, rather than a best-effort post-commit callback;
2. a narrow historical-read rule for the removed UID that exposes only its protection record while status is removed;
3. an idempotent UID-level removed-to-left acknowledgement bound to the removal operation and protected-record digest;
4. a rule/transaction guard that prevents protected allocation or settlement facts from being changed after removal, or an equivalent snapshot whose digest remains authoritative;
5. a re-invitation predicate requiring the prior acknowledgement;
6. a terminal cleanup gate that waits for all eligible acknowledgements before using the existing fenced lease.

No immutable copy of unrelated revisions and no write on every ordinary financial mutation is required by this narrowed policy. A snapshot created at removal is the only new lifecycle write; chunking adds writes proportional to protected records, not to all revisions.

### 13.4 Comparative resource estimate

These are source-derived estimates, not measured production consumption.

| Operation | Current/active path | Simplified protected-history path |
|---|---|---|
| Ordinary expense/settlement mutation | Existing group transaction, affected current heads, receipt and revision writes | Unchanged; no per-mutation history write |
| Authorized removal | Existing membership/root/receipt transaction plus best-effort notice write | Existing transaction plus one protected manifest and bounded protected payload chunks; notice delivery becomes retryable/idempotent |
| Removed-member reconnect | Ordinary active reconciliation is denied after revocation | One notice/status read, one manifest/chunk read set, local verification/persistence, one idempotent acknowledgement write; no unrelated history backfill |
| Multiple devices | No acknowledgement state | One UID-level acknowledgement; later devices read status and warn without performing cleanup |
| Terminal cleanup | Current lease and broad descendant purge can run without removed-member ack | Existing lease/purge retained, but gate reads acknowledgement state first |
| Storage | Current mutable heads and existing receipts | O(P) protected data per removed member until acknowledgement, where P is that member's linked expenses/settlements; not O(R) all historical revisions |
| Writes | Existing writes plus best-effort notice | One removal snapshot/manifest, bounded chunks if needed, and one acknowledgement; no recurring listener/polling |

A protected set with K entities requires approximately one manifest plus O(K) chunk/entity writes at removal, and O(K) reads for a removed member's final sync. If a compact single document fits, this is one snapshot write/read. Existing removal already performs bounded financial reads for zero-balance verification; the added cost is the retained protected payload and acknowledgement. No production quota or bill measurement was run, so indefinite-retention capacity remains **NOT ESTABLISHED** under Spark limits.

### 13.5 Security and financial risks remaining

- The current client invariant cannot protect against a modified client that bypasses it; Firestore rules must enforce the approved member-specific boundary or the protected snapshot must be authoritative.
- Current heads cannot reconstruct a deleted or overwritten protected allocation after removal.
- The current removal notice is written after the membership transaction and errors are swallowed (groupPublication.ts:329-438, removalNoticeService.ts:27-84); interruption can leave no trigger for automatic final sync.
- No current rule supports removed-to-left acknowledgement (firestore.rules:1170-1265 only supports active self leave), and cleanup currently does not wait (cloudGroupDeletion.ts:540-760).
- A terminal former-member read must be restricted to the protected boundary; the current terminal-participant rule is broader than the narrowed policy.
- Re-invitation can currently occur before final acknowledgement.
- Pending offline financial operations remain a local disposition problem; final sync must not acknowledge while unresolved protected mutations or ambiguous causal state remain.
- Personal-ledger operations remain Android-only; Web may remove its local copy but must not execute or imply Android ledger transforms.

### 13.6 Clean-start compatibility and rollout

The owner has supplied a clean-start premise: there are zero existing users and cloud groups, no production records requiring migration, and no previous application version requiring compatibility. The final implementation is therefore designed directly against the approved schema.

- No legacy schema conversion, historical backfill, mixed-version reader, or legacy membership conversion is required.
- The snapshot schema still needs an explicit version and deterministic digest for future backup/restore, interruption recovery and multi-device synchronization.
- Removal publication must capture protected data from the authoritative committed boundary, not from an unverified stale local backup.
- Future backups restore only authorized local read-only history and must respect protection records, cleanup state and tombstones.
- Terminal tombstones retain the member-protection acknowledgement set until cleanup is complete.
- No future restore or local backup may republish a deleted group or grant active access.

### 13.7 Focused regression requirements

After separate owner approval, add only focused coverage:

1. Local expense edit/delete involving a departed payer or split is rejected; an unrelated active expense remains editable.
2. Firestore rejects a crafted protected payer/split mutation after removal; unrelated active financial mutation remains allowed.
3. Settlement amount/status/reversal and deletion involving a departed member are rejected locally and by rules; unrelated settlement behavior remains unchanged.
4. The removed member's zero-balance proof remains unchanged after rejected mutations.
5. A new expense/settlement cannot add a removed/left participant.
6. Capture and retrieve only the removed member's protected records; later unrelated records are not required or exposed.
7. Interrupted notice delivery, protected-history capture, download, persistence, and acknowledgement resume idempotently.
8. Repeated acknowledgement and duplicate delivery produce no duplicate records or writes.
9. Two removed UIDs, two devices for one UID, account switching, obsolete backup restore, and reinvitation-before/after-ack behave as specified.
10. Virtual Last Member cleanup waits for acknowledgements, then uses the existing fenced lease and preserves the terminal tombstone.
11. GE-001 and GE-003 regressions remain separate; GE-002 remains NOT REPRODUCED unless new evidence changes it.
12. Android Keep Ledger, Complete Deletion, Web local removal, personal-ledger preservation, and no-republication remain covered by the existing focused requirements.

## 14. Revised status

- Task 001A: accepted with findings and closed; successful evidence preserved.
- GE-001: **CONFIRMED DEFECT**.
- GE-002: **NOT REPRODUCED**; mounted Android/Web orchestration remains unverified.
- GE-003: **CONFIRMED DEFECT**.
- Full immutable storage of every financial revision: **SUPERSEDED by the owner clarification; not required**.
- Member-specific final historical synchronization: **PARTIALLY SUPPORTED; not sufficient end-to-end as currently implemented**.
- Virtual Last Member: **PARTIALLY SUPPORTED** by the existing lease authorization, **UNSUPPORTED** by current acknowledgement/cleanup gating.
- Indefinite retention/resource capacity: **NOT ESTABLISHED**; estimates above are source-derived only.
- Minimum architecture: **one immutable member-protection manifest with bounded protected payloads, narrow rules, durable notice/ack, re-invitation gate, and cleanup gate**, approved in principle; final implementation remains unauthorized.
- Clean-start compatibility: **no migration, historical backfill, mixed-version support, or legacy membership conversion required**.
- Application remediation: **NOT AUTHORIZED**.
- Task 001B: **ON HOLD** pending owner review of the final technical implementation specification.
