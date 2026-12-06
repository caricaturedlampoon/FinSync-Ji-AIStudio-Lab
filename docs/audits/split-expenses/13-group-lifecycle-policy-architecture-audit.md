# Group Lifecycle Policy and Architecture Audit

**Audit date:** 2026-12-05  
**Scope:** policy and architecture audit only; no application, dependency, Firebase-rule, production, build, deployment, commit, or push change  
**Task status:** Task 001B implementation remains **ON HOLD** pending owner review and approval of the lifecycle policies below  
**Baseline:** main at 62a0112cde8a867dad4f2d7318f150457b7ff125

## Executive conclusion

The checked-in architecture broadly conforms to the approved product boundaries:

- one shared Group Expenses domain for Android and Web;
- separate personal and group IndexedDB stores;
- durable group outbox, operation IDs, causal ancestry, receipts, revisions, checkpoints, conflicts and journals;
- integer-paise accounting with canonical balance and settlement validation;
- UID-based trusted-group authorization;
- account-scoped local tombstones and resumable local deletion;
- no-republication intent for missing, terminal, or tombstoned groups; and
- personal-ledger callbacks kept behind the Android/local boundary.

The audit also confirms that the lifecycle contract is incomplete at three architectural boundaries:

1. **Cloud absence versus synchronization safety.** The application can classify authoritative cloud state as found, not found, permission denied, or network error, and the repository can purge a local copy after a controlled absence decision. The ordinary Android/Web deletion orchestration does not expose that safe local-only recovery route when durable pending synchronization blocks normal closure. This remains **GE-001 — CONFIRMED DEFECT**.

2. **Historical membership versus active authorization.** A departed member is removed from the active roster and retains a historical local slot, but the Keep Ledger flow resolves only active members. Departure provenance also omits actorMemberId in the shared actor context. This remains **GE-003 — CONFIRMED DEFECT**.

3. **Membership acknowledgement versus financial-history completeness.** The implementation has separate concepts for membership status, financial revision, checkpoint, receipts, and local deletion, but the approved policy does not yet define which combinations are sufficient for former-member local removal, post-removal offline mutation handling, or a durable user-facing “final membership acknowledgement” state. This is an **architectural/policy gap**, not a newly confirmed defect.

**GE-002 remains NOT REPRODUCED.** The eight isolated service-level scenarios passed. Android/Web mounted orchestration was not established by that evidence and remains a verification gap, not a confirmed defect.

No conclusion in this report authorizes implementation.

## Evidence and policy hierarchy

The audit used the following authority order:

1. AGENTS.md, ARCHITECTURE.md, REQUIREMENTS.md, current DEVELOPMENT_HANDOFF.md, and the accepted Task 001A evidence;
2. checked-in source and Firestore rules;
3. TASK_001B.md as a proposed remediation specification;
4. FINSYNC_RELIABLE_SYNC_ARCHITECTURE.md (FRSA) as a historical design discussion and proposed architecture;
5. any discoverable historical audit/policy material.

The repository index did not expose additional documents under docs/development-history or separate lifecycle/policy/retention reports beyond the current audit records and FRSA. Historical proposals are therefore treated as supporting evidence, not as binding requirements where current approved documentation is more specific.

### FRSA conflicts and non-binding proposals

FRSA describes the desired direction of the system and is compatible with the current architecture at the principle level: local-first operation, durable retryable cloud publication, immutable operation identity, revisions, receipts, reconciliation, conflict preservation, personal archive isolation, cloud tombstones, and local historical retention.

The following FRSA details are not established as current mandatory policy by the current repository documents:

- an exact 30-second debounce requirement after publication;
- a particular change-log/cursor implementation as the only sync mechanism;
- every lifecycle edge case listed in FRSA as already implemented;
- a general requirement that every deletion wait for complete financial-history download;
- a universal requirement that all closure paths create settlement transactions.

Current approved policy instead emphasizes revision-based incremental reconciliation, bounded reads, receipt/checkpoint reuse, idempotent outbox processing, zero unnecessary recurring reads/writes, and preserving the existing financial and personal-ledger boundaries. These differences are recorded for owner decision rather than silently resolved.

## Existing approved policy versus actual implementation

| Area | Approved/current policy | Actual implementation and evidence | Audit result |
|---|---|---|---|
| Repository boundary | One shared Group Expenses implementation; personal ledger remains local and Android-only | Shared hooks/repository/services under src/; separate group IndexedDB and personal AppContext/storage | Conforms |
| Identity | Verified Firebase UID and stable member-slot identity; active authorization must remain strict | Rules authorize active memberUIDs; repository retains historical member slots; active-only viewer resolver is used by Keep Ledger | Conforms for authorization; GE-003 gap for historical removal |
| Financial units | Integer paise; canonical operations; no server-side balance-calculation claim | groupBalanceEngine and repository mutations calculate balances; Firestore rules validate structure/revisions but do not independently calculate balances | Conforms; accepted residual rule limitation |
| Outbox/sync | Durable operations, retries, idempotency, receipts, revisions, causal ancestry and checkpoints | IndexedDB outbox, operation receipts, financialRevision, reconciliation, conflicts and deletion journals are present | Conforms at architecture level |
| Voluntary departure | Shared departure is authorized, synchronized, and financially safe; active roster must lose the member | useGroupExpenses prepares the member change, checks pending work and server zero balance, commits group.leave, then syncs; Firestore removes UID and adds departed UID | Service-level conforming; final UI/history boundary needs policy clarification |
| Removal of another member | Only authorized active member may remove another; target access must be revoked; historical attribution retained | Repository and rules reject self-removal through member.delete, require active editor/member context, retain a removed slot, remove target UID from group membership, add it to departed history | Conforms in source/rules; mounted UI not separately verified |
| Personal archive | Per-user local visibility change; never deletes shared group or other users’ copy | archiveGroupFn calls setGroupArchivedLocally with account-scoped key; no cloud mutation | Conforms |
| Former-member local removal | A departed/removed member needs a safe local-only route, preserving or deleting personal effects according to explicit mode | Repository eligibility returns local_remove after acknowledged departure; Keep Ledger fails in active-only historical resolver before ledger callback | GE-003 confirmed defect |
| Keep Ledger | Detach group linkage while preserving personal records and historical context | AppContext uses detachGroupFromLedgerState through durable group deletion journal; current former-member callback does not reach it | Service helper conforms; end-to-end former-member path fails |
| Complete Deletion | Delete only group-linked personal postings, preserve unrelated records, recalculate affected balances, be resumable/idempotent | Preview uses computeModeBDeletionImpactPreview; actual callback uses removeGroupFromLedgerState and verification; owner Android evidence shows preview succeeds, execution error attribution is not independently captured | Partial; execution source is present but former-member mounted coverage is incomplete |
| Last-member cloud closure | Last active authenticated member may terminal-close after final synchronization; outstanding obligations may be discarded under the approved terminal policy without synthetic settlement | initiateLastMemberCloudClosure and Firestore lastMemberTerminalClosureUpdate require one active UID, increment revision, mark terminal/deleted, revoke invite credentials, retain a terminal root for cleanup | Conforms to current terminal policy; owner must confirm discarded-balance wording |
| Administrative deletion | Administrative emulator access may delete descendants/root for audit fixtures; ordinary client must not gain privileged credentials | Recovery harness used Firebase emulator administrative recursive deletion; client rules permanently preserve compacted terminal tombstone and do not allow ordinary root deletion | Conforms to test boundary |
| Missing-cloud recovery | Not-found must not be confused with denial or unavailable; no republication; user-controlled local removal needs a safe route | backupGroupReconciliation distinguishes not_found, permission_denied and network_error, cleans the user index on not_found, and does not publish; normal UI has no route when pending work blocks closure | GE-001 confirmed defect in orchestration |
| Obsolete backup restoration | Tombstoned groups remain purged; deleted/terminal groups are locked locally; active groups refresh; local-only groups are untouched | restore classification checks tombstones and lifecycle state; server lookup uses getDocFromServer; not-found does not republish; terminal groups are local read-only history | Conforms in focused recovery evidence |
| Membership index | Index cleanup must not be treated as proof of cloud deletion; cleanup must be authorized and account-scoped | backup reconciliation calls removeUserGroupIndex only after not_found or terminal classification; terminal rules authorize cleanup through lease; recovery harness verified index cleanup | Conforms in focused scenario |
| Android/Web parity | Shared source should produce equivalent lifecycle policy; platform wrappers may differ but must be traced | Shared hook/modal/repository are common; Web personal-ledger boundary differs because Web does not host personal ledger; mounted orchestration was not fully exercised | Source parity likely; runtime parity gap |

## Comprehensive lifecycle policy matrix

The matrix distinguishes shared cloud membership operations from local personal actions. “Financially zero” means the canonical balance summary shows no unresolved obligation for the affected scope; it does not mean a settlement record must exist.

| Operation | Authorization / eligibility | Local transition | Cloud transition | Sync / acknowledgement | Active roster and history | Personal ledger | Pending/conflict/tombstone behavior | Android/Web difference |
|---|---|---|---|---|---|---|---|---|
| Voluntary member departure | Active member; shared path prepares the change, requires no blocking local mutation and server-side zero balance for the departing member | Member becomes left; active roster excludes it; historical slot remains | group.leave changes member status to left, removes UID from memberUIDs, adds UID to departedMemberUIDs, and advances financial revision | Outbox operation must publish and be acknowledged; normal UI then reconciles | Active visibility ends; historical attribution remains | No immediate personal-ledger deletion; later local removal is separate | Rejected/pending/conflict blocks ordinary departure; local departure metadata is not yet sufficient for every later action | Shared hook; Web/Android wrappers not independently mounted for all transitions |
| Removal of another member | Active authorized editor/member; cannot remove self; target’s exact balance must be zero and shared mutation must be synchronized | Target slot becomes removed with removedAt/deletedAt; local active roster excludes it | member.delete writes removed tombstone, removes target UID, adds target to departed history; post-commit removal notice/index handling is used | Publication receipt and membership update are required; target loses ordinary reads after UID removal | Historical slot remains for expense attribution | Target’s personal ledger is not modified by another member’s removal | Target’s pending/rejected history is retained locally; no silent purge | Shared source/rules; UI mounted evidence not separately captured |
| Personal group archive | Any local account with a local group copy; no cloud authorization needed | Account-scoped archived flag hides group locally | No cloud write | Immediate local persistence; no cloud acknowledgement | Other accounts remain unchanged; local historical records remain | No financial changes | No deletion tombstone; unarchive reverses local flag | Shared hook; personal ledger remains Android-local |
| Former-member local removal | Member status left/removed/deleted with authoritative departure/removal evidence; local eligibility must not grant active mutation rights | Local deletion journal begins; group data is retained until personal-ledger mode is applied; final purge leaves account-scoped tombstone | No cloud mutation and no attempt to reacquire access | Must not require new cloud access once membership acknowledgement and local safety evidence are sufficient; unresolved financial state requires explicit policy | Active roster remains absent; historical member is used only for attribution/preview | Keep Ledger detaches group links and preserves records; Complete Deletion removes only linked group postings and recalculates affected records | Tombstone and journal prevent restore/publication; unresolved operations must be preserved or explicitly resolved | GE-003 failure is shared source; physical Android evidence exists, Web runtime not established |
| Keep Ledger | Explicit user confirmation; valid historical member identity; personal callback available | Closed history built, ledger linkage detached, then group store purged | None | Durable journal must resume after interruption and avoid duplicate detachment | Historical group/member context may remain in preserved ledger history; active group disappears | Preserve linked personal transactions and contacts; no unrelated mutation | Journal stages ledger-applied before purge; tombstone written; idempotent resume required | Android can execute local ledger callback; Web cannot perform Android personal-ledger operation, so Web policy must be explicit |
| Complete Deletion | Explicit confirmation; preview fingerprint matches current local group-linked data; mode-specific safety checks | Closed history and impact preview are computed; ledger-linked postings removed; group store purged | None for local removal | Same durable journal/idempotency requirement; no cloud republish | Historical group data removed locally after mode completes; tombstone remains | Remove only verified group-linked postings, update balances/debts, preserve unrelated records | Preview must not itself mutate; interrupted run must resume safely | Android owner evidence shows preview; independent mounted execution attribution remains incomplete |
| Last-member cloud closure | Only last active authenticated member; final sync and no pending/failed/conflicted cloud work; current rules allow terminal closure even with outstanding obligations | Local terminal metadata and deletion journal are staged after cloud confirmation | Root becomes terminal/deleted with cleanup pending; invite credentials revoked; later child-first cleanup compacts root to immutable tombstone | Cloud transaction acknowledgement is required before local purge | No active roster; terminal participant authorization is limited to cleanup/history | Closure mode determines personal effect; it is not the same as former-member local removal | Terminal tombstone prevents group ID reuse and republication; cleanup uses lease/fence | Service-level evidence PASS; mounted parity not fully established |
| Administrative cloud deletion | Emulator/admin authority only in audit harness; not an ordinary client capability | Local copies are not automatically trusted as cloud authority | Descendants and root may be physically deleted in isolated emulator audit | Client must classify missing root separately from denial/unavailable | Local historical copy remains until user-controlled action or backup reconciliation | Existing local-ledger policy applies only after explicit user mode | No client admin credential; tombstone/no-republish required | Audit-only operation; never production |
| Missing-cloud local recovery | Authenticated user may act only after authoritative absence is established; not after denial/offline | Recovery journal records absence evidence; user selects local Keep Ledger or Complete Deletion; group purges and tombstone persist | No write and no reconstruction | Pending/leased/rejected/conflicted operations require explicit disposition; ordinary shared closure guard remains unchanged | Local active roster disappears; historical data handled by selected mode | Existing mode policy applies | Index cleanup is not deletion proof; tombstone blocks publication/restore | GE-001 path absent in shared UI |
| Obsolete backup restore | Restore process may inspect account-scoped local groups and tombstones; cloud lookup is server-authoritative | Tombstoned groups stay purged; terminal groups become locked local history; local-only groups are untouched | Active found groups refresh metadata; no-found groups do not publish | Network/permission errors defer action; not-found is the only absence classification | Departed local copies remain locally classified; active membership is not inferred from stale backup alone | Generated group postings are deduplicated/removed only per existing restore policy | Tombstones and lifecycle classification prevent resurrection | Shared reconciliation; personal ledger remains Android-local |
| Re-invitation after departure | Active member/editor; historical slot may be reused only under approved invitation/claim rules | Historical slot becomes pending/active only after valid claim | UID may be restored to memberUIDs and removed from departedMemberUIDs under rule-validated receipt | Claim/join receipt and membership update are atomic | Active roster returns only after authoritative join | No automatic personal-ledger rewrite | Historical slot identity preserved; no arbitrary rebinding | Shared rules/service; not part of GE-001/GE-003 correction |

## Financial eligibility matrix

The current implementation checks balance and synchronization state, not the existence of a particular settlement document. A zero balance can therefore be reached by the expense allocation itself, by one or more settlement records, or by a supported non-cash/third-party adjustment. The following matrix records the current source behavior and the policy questions still requiring owner approval.

| Financial state | Voluntary departure / remove another member | Former-member local removal | Last-member cloud closure | Personal archive | Policy interpretation |
|---|---|---|---|---|---|
| Empty group | Eligible after ordinary sync and membership checks | Eligible if departure/removal is authoritative | Eligible for one remaining active authenticated member | Always local-only eligible | No settlement transaction is required |
| Expenses with zero net balance and no settlement transaction | Eligible if canonical/server summary is reconciled and target balance is zero | Eligible after authoritative departure/removal; history can be preserved or deleted locally | Current terminal path permits closure after final sync | No effect | Settlement records are not mandatory by source |
| Outstanding balance | Blocks voluntary departure/removal through server zero-balance check | Should not be assumed to block local removal if the user is already authoritative departed; local mode must preserve/delete linked records safely | Current terminal policy discards outstanding obligations without synthetic settlements after final sync | No effect | Shared membership termination and local purge are distinct |
| Partially settled balance | Blocks affected member departure/removal until target balance is zero | Local removal may proceed only under an explicit historical-retention policy; current GE-003 path does not establish a separate financial reconciliation requirement | Current terminal policy may discard remainder | No effect | Owner must decide whether local removal requires a zero personal net or only a closed membership acknowledgement |
| Fully settled balance | Eligible if no pending/failed/conflicted operations remain | Eligible | Eligible | No effect | “Fully settled” means canonical zero; a settlement document is not implied |
| Pending offline financial mutations | Ordinary shared departure/removal/cloud closure blocks through pending/failed/conflict guards | Current repository classifies local_remove after acknowledged departure, but the complete disposition of pending financial operations is not stated as a policy; do not silently delete or acknowledge | Terminal closure requires no pending local cloud mutations | Archive does not remove outbox work | Policy gap: preserve, reject with reason, or require explicit user review |
| Rejected or conflicting operations | Ordinary shared closure blocks | Local purge must preserve diagnostic operation state or record a durable disposition; current direct purge evidence is not sufficient for UI orchestration | Terminal closure blocks unresolved local mutations | Archive leaves them intact | Policy gap: define user-visible recovery/export path |
| Incomplete local financial history / stale checkpoint | Normal shared closure should remain blocked until reconciliation is sufficient | Former member must not be forced to regain cloud access; local removal requires a documented sufficiency rule | Final sync is required before cloud terminal closure | Archive leaves state intact | Policy gap exposed by GE-003 indicators |
| Negative/positive personal-ledger impact from Complete Deletion | Not a group membership prerequisite by itself | Preview and verified linked IDs govern local deletion; unrelated accounts/debts must remain unchanged | Depends on selected local mode after closure | No change | Personal balance adjustment is not a substitute for group balance validation |

### Exact existing eligibility policy found in source

1. Shared voluntary departure and removal call prepareSharedMemberChange.
2. That preparation checks cloud-deletion feature availability, pending/failed/conflicted local work, and server-side group/member financial zero.
3. Repository mutation requires a current active member for leave; member.delete cannot self-remove and requires an existing target.
4. The group deletion eligibility path returns local_remove for a departed/removed/deleted current member after the local departure is considered confirmed.
5. Normal terminal closure requires final synchronization and a last-active-member condition. It is not equivalent to local removal of a former member.
6. The current source does not make a settlement record itself a universal prerequisite.
7. The current source and rules intentionally allow last-member terminal closure to discard outstanding obligations after the final synchronization barrier.
8. The local deletion journal applies the personal-ledger mode before final group-store purge and is intended to resume idempotently.

The unresolved policy question is not “must every operation be settled?” It is “what financial evidence is sufficient for a former member or missing-cloud user to remove a local copy without access to current cloud history, and how are unresolved local mutations preserved?”

## Membership and deletion state transitions

### Shared departure/removal and later local removal

\`\`\`mermaid
stateDiagram-v2
    [*] --> ActiveMember
    ActiveMember --> PendingDeparture: group.leave staged
    ActiveMember --> PendingRemoval: member.delete staged
    PendingDeparture --> LeftAcknowledged: cloud receipt + member update
    PendingRemoval --> RemovedAcknowledged: cloud receipt + member update
    PendingDeparture --> ActiveMember: rejected/conflict/retry
    PendingRemoval --> ActiveMember: rejected/conflict/retry
    LeftAcknowledged --> HistoricalLocalCopy
    RemovedAcknowledged --> HistoricalLocalCopy
    HistoricalLocalCopy --> LocalRemovalEligible: authoritative status + local safety rule
    HistoricalLocalCopy --> BlockedLocalRemoval: unresolved history/identity/policy barrier
    LocalRemovalEligible --> KeepLedgerJournal: user selects Keep Ledger
    LocalRemovalEligible --> CompleteDeletionJournal: user selects Complete Deletion
    KeepLedgerJournal --> LocalTombstone
    CompleteDeletionJournal --> LocalTombstone
    LocalTombstone --> PurgedLocalGroup
    BlockedLocalRemoval --> HistoricalLocalCopy: retry/review/recovery
\`\`\`

Authoritative departure acknowledgement changes access and active-roster visibility. It does not, by itself, prove that a former member has a complete financial-history snapshot. The policy must state whether local removal needs only the acknowledgement plus a locally verified history, or additionally a financial revision/checkpoint condition.

### Missing-cloud recovery

\`\`\`mermaid
flowchart TD
    A[Published local group remains] --> B[Server-authoritative root lookup]
    B -->|found| C[Normal membership/revision path]
    B -->|permission denied or revoked| D[Keep local history; do not delete]
    B -->|network/unavailable| E[Defer; retry; do not delete]
    B -->|not found| F[Record absence evidence and local recovery journal]
    F --> G{Unresolved pending/leased/rejected/conflicted work?}
    G -->|yes| H[Apply explicit policy: preserve and review, or durable blocked state]
    G -->|no| I[Offer local-only Keep Ledger / Complete Deletion]
    H --> I
    I --> J[Apply personal-ledger mode]
    J --> K[Write account-scoped tombstone]
    K --> L[Purge local group and clean eligible index]
    L --> M[Block restore/publication/republication]
\`\`\`

The current code implements the classification and repository-level purge pieces but does not connect the not-found result to the ordinary user-facing deletion flow when the normal synchronization guard is persistently blocked.

## Offline removal and final synchronization sequence

The approved architecture should treat the following as separate checkpoints:

1. **Local intent:** user initiates leave/removal or local recovery; an operation ID and local journal entry are durable.
2. **Membership authorization:** the operation is accepted only from an authorized active identity. This is the cloud access boundary.
3. **Cloud membership acknowledgement:** the group root and member document reflect left/removed status; the UID is absent from active memberUIDs and present in the appropriate historical list; the operation receipt is available.
4. **Local membership application:** the local member slot becomes historical and the active roster hides it. This is the minimum evidence that ordinary group mutation access has ended.
5. **Financial-history state:** local financialRevision, lastSyncedRevision, checkpoint, receipt range, and any incomplete-history indicator are evaluated independently. This is not the same as membership acknowledgement.
6. **Pending-operation disposition:** pending, leased, rejected, conflicted, dependency-blocked, and already acknowledged operations are enumerated. No operation is silently deleted or marked successful.
7. **User-controlled local mode:** if the policy says local removal is safe, the user chooses Keep Ledger or Complete Deletion. If not, the UI presents a durable blocked/review path.
8. **Personal-ledger journal:** the real callback applies the selected mode exactly once. Keep Ledger detaches links; Complete Deletion removes only verified group-linked postings and recalculates affected balances.
9. **Local group purge:** after the personal callback and verification, group data is purged, an account-scoped tombstone records the mode and evidence, and eligible user-index cleanup occurs.
10. **No republication:** backup restore, discovery, outbox retry, and startup reconciliation must observe the tombstone/recovery disposition and never recreate the deleted cloud group.

Current implementation has steps 1–5 and 8–10 in separate services, but step 6’s user-visible disposition and the sufficiency rule between steps 4 and 7 are not fully specified. GE-001 is the missing orchestration; GE-003 is the historical identity failure at step 8.

## Architecture and source audit

| Source location | Relevant path | Finding |
|---|---|---|
| src/hooks/useGroupExpenses.ts | leaveGroup, removeMemberFromGroup, deleteGroupWithModeFn, getActorContext | Shared entry point. Membership changes prepare and sync. Actor context omits actorMemberId. Keep Ledger calls active-only viewer resolution before ledger callback. |
| src/components/debts/DeleteGroupModal.tsx | eligibility, preview, mode selection, submit, labels | Real preview and submit callbacks are wired. Former departed state can still display “Leave & Keep Ledger”; local_remove needs a mode-specific label. |
| src/groupExpenseRepository/indexedDbRepository.ts | eligibility, leaveGroup, removeMember, archived flag, tombstones/outbox | Retains left/removed slots, excludes them from active roster, distinguishes local_remove, and persists durable records. Local-remove eligibility does not itself establish a policy for unresolved financial operations. |
| src/groupExpenseRepository/groupDeletion.ts | executeSequencedGroupClosure, executeDurableGroupDeletion | Shared closure barriers and resumable stages: intent, sync shutdown, personal ledger, group purge, verification, finalized/tombstone. This is the correct orchestration boundary for Task 001B. |
| src/services/firebase/cloudGroupDeletion.ts | verifyServerGroupFinancialZero, assertNoPendingLocalMutationsForCloudDeletion, initiateLastMemberCloudClosure, cleanup | Server balance and pending-work guards exist. Terminal closure preserves a root tombstone and performs child-first cleanup under a lease. |
| src/services/firebase/groupPublication.ts | group.leave/member.delete publication | Uses revisions, receipts, membership proof, target UID removal, historical departed marker, and post-commit removal notice handling. |
| src/services/firebase/groupRevisionReconciliation.ts | readServerRevision/reconcile | Uses root revision, financialRevision, receipts and checkpoints. A revoked former UID cannot continue ordinary group reconciliation. |
| src/services/backupGroupReconciliation.ts | fetchAuthoritativeGroupCloudState/reconcileRestoredGroupsWithCloud | Explicitly separates found, not_found, permission_denied and network_error; not-found cleans the user index without republishing; tombstones and terminal state prevent resurrection. |
| src/services/firebase/groupRepository.ts | user group-index helpers | Index cleanup is scoped and is not itself treated as cloud deletion proof. |
| src/context/AppContext.tsx | preview/apply/verify personal ledger callbacks | Keep Ledger detaches group links; Complete Deletion removes linked postings and recalculates local financial state; durable flush/verification boundaries exist. |
| src/utils/groupPassbookSync.ts | computeModeBDeletionImpactPreview | Dry-run preview uses the same group-linked records intended for deletion. |
| src/context/GroupExpenseContext.tsx | ledger callback wiring and accounting projection | Keeps personal ledger callbacks behind the shared group context boundary; skips tombstoned/in-progress records. |
| firestore.rules | membership, financial revision, terminal closure, cleanup, member/index notices | Active UID membership is the cloud authorization boundary. Departure/removal updates require receipt and revision proof. Terminal root cannot be deleted by ordinary clients; cleanup compacts it to immutable tombstone. |
| docs/audits/split-expenses/08-task-001a-user-purge-path-result.md | GE-001 result | Confirms direct repository purge and administrative recovery evidence, but ordinary user-action path fails when normal synchronization is persistently blocked. |
| docs/audits/split-expenses/11-task-001a-ge002-result.md | GE-002 result | Eight service-level scenarios pass; mounted orchestration remains unverified. |
| docs/audits/split-expenses/12-task-001a-ge003-result.md | GE-003 result | Android evidence confirms historical identity/removal failure and successful impact preview; source does not independently attribute the Complete Deletion error. |
| docs/tasks/TASK_001B.md | Proposed remediation | Good evidence-supported scope; needs the policy decisions and state distinctions in this report before implementation begins. |

## Defect, gap, ambiguity, and hypothesis register

### Confirmed defects

**GE-001 — CONFIRMED DEFECT.**  
The normal Android/Web Delete Group path treats durable pending synchronization as a blocker, which is correct for shared closure, but provides no user-controlled local-only recovery after authoritative cloud absence is established. Repository purge and backup reconciliation primitives exist; the ordinary UI orchestration does not connect them. Implementing a bypass that simply ignores pending work would be unsafe and would not satisfy the policy.

**GE-003 — CONFIRMED DEFECT.**  
The former-member local-removal path is eligible at the repository layer, but Keep Ledger calls an active-only getGroupViewerMember resolver. A departed account therefore fails before the actual personal-ledger callback and purge. Android evidence also shows the same identity error in both Keep Ledger and Complete Deletion screens, but current source independently proves the Keep Ledger precondition failure only. actorMemberId is absent from the shared actor context, and the local departed-member metadata is insufficiently complete for a disconnected historical workflow.

### Architectural gaps

1. No explicit lifecycle state machine or persisted distinction between membership acknowledged, financial history complete, local removal eligible, and local removal blocked.
2. No single policy for pending/leased/rejected/conflicted financial operations when the cloud is absent or membership has been revoked.
3. Historical member identity is stored but not consistently resolved by all local deletion modes.
4. Departure provenance does not consistently carry actorMemberId, limiting auditability and closed-history construction.
5. The normal UI does not expose the already-implemented authoritative cloud classification and repository purge capability as a safe recovery action.
6. Android personal-ledger execution has a real callback; Web does not host the personal ledger, so Web local-removal semantics require an explicit policy boundary rather than assumed parity.
7. “Incomplete expense history” is surfaced without a documented rule stating whether it blocks Keep Ledger, Complete Deletion, both, or neither after membership access is revoked.
8. FRSA target details such as exact debounce timing and a change-log-only sync model are not adopted as current binding requirements.

### Policy ambiguities requiring owner decision

- Is an acknowledged left/removed membership plus a locally verified historical snapshot sufficient for local removal, even when financialRevision is newer in the cloud and inaccessible?
- Must a former member’s own canonical balance be zero before local removal, or does committed membership termination transfer the responsibility to local retention/deletion policy?
- What should happen to pending offline financial operations created before the user learned about removal: preserve as rejected diagnostics, offer export/review, or require a support/recovery action before purge?
- Does missing-cloud local recovery require an administrative proof unavailable to ordinary production clients, or can a server-authoritative not-found read plus durable account evidence be sufficient?
- Should Keep Ledger and Complete Deletion be offered on Web when the Web workspace has no personal ledger, or should Web present a local group-only removal mode with an explicit Android handoff?
- Should the action label for an already departed member be “Remove from this device,” “Leave & Keep Ledger,” or a mode-specific label selected from the state machine?
- Does terminal last-member closure intentionally discard all outstanding obligations without settlement records? Current rules/source say yes; the UI and task policy should state it plainly.
- Should a group with incomplete local history be locally removable in Complete Deletion because the user is deleting the local copy, or must the user first obtain a complete local snapshot to protect a personal ledger?

### Unverified hypotheses — do not classify as defects yet

- The owner-observed Android/Web departure-order difference in GE-002 may be a platform orchestration issue, but the isolated service harness did not reproduce it and mounted orchestration remains unverified.
- The identical Complete Deletion error may be a stale shared modal error, a shared precondition, or a runtime callback path not represented by the current source branch; a mounted rerun with separate logs is required.
- The exact treatment of a pending financial operation after cloud membership revocation depends on outbox-worker behavior for the specific operation and must be tested before policy is finalized.
- The exact Firestore error surfaced for every revoked/removed subcollection read is rules/runtime dependent; the source and recovery harness establish the intended distinction but not every UI rendering path.

## Recommended policy decisions before Task 001B implementation

1. Approve a lifecycle state model with separate fields or derived statuses for:
   - active membership;
   - membership operation pending;
   - departure/removal acknowledged;
   - financial history complete/incomplete;
   - local removal eligible/blocked;
   - personal-ledger mode in progress/completed;
   - account-scoped tombstone/recovery disposition.

2. Define an authority ladder for cloud absence:
   - found;
   - terminal/tombstoned;
   - permission denied/revoked;
   - unavailable/offline;
   - authoritative not_found.
   Only authoritative not_found or a terminal/tombstone policy may enable missing-cloud local recovery.

3. Define unresolved-operation handling explicitly. A local purge must either:
   - preserve operation and conflict diagnostics in a durable recovery/tombstone record and make the user’s choice explicit; or
   - remain durably blocked with retry/export/support options.
   It must never silently acknowledge, delete, or retry publication of a missing group.

4. Define the minimum former-member evidence for local removal. The recommended conservative rule is:
   - committed left/removed status and receipt;
   - stable historical member ID and UID binding;
   - local financial records sufficient for the selected personal-ledger mode;
   - explicit disposition of all local outbox/conflict records;
   - no requirement to regain revoked cloud access.

5. Preserve active-member authorization. Historical resolution must never authorize expense, settlement, invitation, or membership mutations.

6. Define Web behavior for personal-ledger modes. A shared UI should not imply that Web can mutate Android-only personal data. Either expose a clearly scoped group-local removal action on Web or route the personal-ledger modes to an Android-capable flow.

7. Adopt or explicitly defer FRSA’s exact timing/change-log proposals. Do not add a second sync engine merely to satisfy historical prose.

## Proposed revisions to TASK_001B.md

These are proposed documentation changes for owner approval, not implementation authorization:

### GE-001 additions

- Add the lifecycle authority ladder and require a durable absence-evidence record before local recovery.
- Add an explicit unresolved-operation decision state rather than treating all pending work as either silently discarded or an unconditional permanent blocker.
- Require the UI to show why normal shared closure is blocked and why local recovery is safe, with no cloud write or republish path.
- Require separate acceptance cases for not_found, permission-denied/revoked, terminal root, and network/unavailable.
- Require tombstone metadata to include membership status, financial revision/checkpoint, pending-operation summary, absence classification, selected mode, and recovery journal ID.

### GE-003 additions

- Define a historical resolver contract returning stable member ID, UID, departure/removal status, departure operation ID, membership revision, financial checkpoint, and provenance.
- Require actorMemberId in departure activity/provenance where schema compatibility permits.
- Split Keep Ledger and Complete Deletion preconditions and errors so one mode cannot reuse a stale error from the other.
- Require action labels to derive from local lifecycle state, especially after acknowledged departure.
- Require an explicit rule for incomplete financial history and a test proving that failed attempts do not partially modify personal records.

### GE-002 additions

- Preserve NOT REPRODUCED.
- Add mounted Android/Web orchestration as a separate verification work item only if owner wants it.
- Do not change membership or synchronization semantics speculatively.

### Cross-cutting additions

- Add the state-transition diagrams and financial matrix from this report to the implementation review package.
- Require regression coverage for every state transition, not just successful terminal closure.
- Require rollback to be limited to documentation/source changes introduced by Task 001B; no schema migration or destructive data operation should be introduced without a separately approved migration and recovery plan.

## Verification status and remaining gaps

| Verification area | Status |
|---|---|
| Task 001A exact five-member/50-expense fixture | PASS; preserved and not repeated |
| Financial diversity workload | PASS; preserved and not repeated |
| Independent bidirectional synchronization | PASS for the documented isolated workload; preserved and not repeated |
| Administrative hard deletion and missing-cloud recovery harness | PASS for isolated emulator scenario; ordinary UI route remains GE-001 defect |
| GE-002 service-level scenarios | PASS / NOT REPRODUCED; mounted Android/Web orchestration unverified |
| GE-003 Android physical evidence | PARTIAL but defect reproduced; Web runtime and independent Complete Deletion attribution unverified |
| Current lifecycle source/rules trace | PASS as a read-only architecture audit |
| Production Firebase or Hosting | NOT RUN |
| APK/AAB/build/deployment | NOT RUN |
| Application remediation | NOT AUTHORIZED |

## Owner-review outcome requested

Before any Task 001B implementation, the owner should approve or revise:

- the lifecycle state model;
- the authority ladder for missing cloud;
- unresolved outbox/conflict disposition;
- former-member local-removal sufficiency;
- Web semantics for personal-ledger modes;
- terminal closure/discarded-balance wording; and
- which FRSA proposals, if any, become binding current policy.

Until those decisions are recorded, Task 001B remains proposed and implementation remains on hold.
