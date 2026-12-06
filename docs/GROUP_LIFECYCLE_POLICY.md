# FinSync Group Lifecycle Policy

**Policy status:** Owner-finalized policy for Task 001B implementation  
**Effective scope:** Shared Group Expenses on Android and Web  
**Implementation status:** Phase 001B.2 is owner-accepted. Phase 001B.3 implementation is present with focused verification; owner acceptance remains pending. Phase 001B.4+ remain on hold.
**Financial unit:** integer paise  
**Authoritative boundaries:** shared group data in Firebase/Firestore; personal ledger and private financial records remain local to Android  
**Clean-start premise:** zero existing users and cloud groups; no legacy migration, historical backfill, mixed-version support, or previous-version compatibility is required

## 1. Purpose and non-negotiable boundaries

This policy defines membership termination, historical synchronization, terminal closure, local removal, recovery, and cloud-retention behavior for published groups.

The policy preserves:

- one shared Group Expenses repository/domain for Android and Web;
- separate personal-ledger and group IndexedDB stores;
- verified Firebase UID authorization and stable historical member-slot identity;
- canonical integer-paise accounting and settlement validation;
- durable outbox operations, receipts, revisions, checkpoints, conflicts, journals, and tombstones;
- no republication of missing, deleted, terminal, or locally purged groups;
- no privileged client credentials or second synchronization engine; and
- preservation of unrelated personal accounts, debts, transactions, contacts, investments, and historical records.

Firestore rules remain an authorization and structural-integrity boundary. They do not independently calculate balances. The accepted modified-client overpayment limitation remains unchanged.

## 2. Membership states and provenance

A member slot has one lifecycle state:

| State | Meaning | Active authorization | Historical retention |
|---|---|---|---|
| pending | Invited slot has not been claimed by an authenticated account | None | Slot and invitation metadata remain |
| active | Authenticated current member | May perform authorized shared actions according to role and balance policy | Current and historical attribution retained |
| removed | Authorized member was involuntarily removed; final historical synchronization is pending | None; shared editing is disabled | Historical identity, attribution, and required cloud history retained |
| left | Membership has terminated and final historical synchronization is acknowledged | None; shared editing is disabled | Historical identity and attribution retained |

Voluntary departure transitions directly from active to left after the departure operation is committed and acknowledged. Involuntary removal transitions from active to removed. A removed member automatically transitions to left only after successful final historical synchronization.

The original voluntary or involuntary provenance is immutable and must remain distinguishable after the state becomes left. A member slot must not be deleted or rebound in a way that loses its historical identity. Re-invitation may reuse the historical slot only after the prior membership’s final historical synchronization has completed.

Removed and left members are excluded from:

- active member rosters;
- expense and settlement participant selections;
- new shared mutations;
- active authorization checks; and
- active balance-editing workflows.

They remain available for historical attribution, local history, reconciliation evidence, and authorized final synchronization.

Invited-only slots that never claimed authenticated membership do not create final-synchronization obligations and must not block terminal cloud cleanup.

## 3. Shared membership operations

### 3.1 Voluntary departure

A voluntary departure requires:

- an active authenticated member;
- zero outstanding balance for the departing member under canonical integer-paise accounting;
- required synchronization completed; and
- normal outbox, conflict, revision, and receipt safeguards satisfied.

No artificial settlement transaction is created merely to make the balance zero.

After the cloud transaction is committed and acknowledged:

- the member slot becomes left;
- the UID is removed from active memberUIDs;
- historical departure provenance and attribution remain;
- the active roster and financial selections exclude the member; and
- no renewed shared write authorization is granted.

### 3.2 Involuntary removal

Authorized removal of another member requires:

- an active authorized remover;
- a target member other than the remover;
- target balance equal to zero;
- required synchronization completed; and
- the existing role, revision, receipt, and authorization checks.

Removal changes the target slot to removed, revokes active cloud access, removes the UID from active membership, preserves historical attribution, and records the original removal provenance. The removed account receives the removal notice through the approved user-scoped notice mechanism and completes final historical synchronization after reconnection.

## 4. Automatic final historical synchronization

When a removed member reconnects, the application must automatically:

1. receive authoritative removal status;
2. notify the user immediately;
3. disable all shared editing and active group actions;
4. obtain the protected financial history for that member up to the committed removal boundary;
5. verify protected expenses, payer amounts, split allocations, settlements, stable member attribution, receipts, causal proof, and durable local persistence;
6. avoid downloading or reconstructing unrelated group records merely because they changed before the boundary;
7. write an idempotent final-synchronization acknowledgement; and
8. transition the member from removed to left.

The protected set includes every expense in which the removed member is a payer or split participant, every settlement involving that member, the stable member slot and departure provenance, and the operation/receipt evidence needed to verify those records and the member’s zero-balance boundary. The protected set may use member-specific projections plus integrity digests; complete historical reconstruction of unrelated expenses is not required.

This policy does not require complete immutability of every group record. It requires that a removed member’s protected payer amounts, split allocations, settlement facts, zero-balance boundary, and historical attribution remain verifiable and unchanged for final synchronization. After removal, protected allocations and settlements must be either rejected by the canonical mutation path and Firestore authorization or represented by an approved immutable member-protection snapshot. Later unrelated group activity must not be exposed to the removed member and need not be reconstructed.

There is no manual acknowledgement button and no manual synchronization requirement. Reconnection starts the process; successful final synchronization completes it.

A final synchronization boundary is the committed removal revision or equivalent authoritative boundary recorded with the removal operation. A client must not infer the boundary from a stale local checkpoint.

Interrupted work remains resumable through the existing outbox, reconciliation, receipt, checkpoint, and recovery mechanisms. A partial download never creates a left acknowledgement.

If the cloud is unavailable, permission is denied, the removal notice is missing, receipts are incomplete, or the protected history cannot be verified, the member remains removed and locally recoverable. The application must not expose later financial revisions and must not restore shared write authorization.

Multiple devices authenticated to the same UID share one account-level acknowledgement. A successful final synchronization on one device is sufficient to acknowledge the UID. Other devices may retain incomplete local history, but must display an appropriate warning and must not use that local state for shared mutation or cleanup authorization.

## 5. Virtual Last Member and terminal closure

The last active member may logically close a group after the existing final synchronization and confirmation requirements, even if removed members are offline.

Terminal closure:

- may discard outstanding group obligations after an explicit warning;
- does not create synthetic settlements;
- does not automatically erase personal records;
- revokes invitations and active shared write access;
- creates an authoritative terminal root/tombstone state; and
- never republishes the group.

Physical cloud cleanup is separate from logical terminal closure. Cleanup must wait until every eligible removed member has completed final historical synchronization. The final removed member to complete synchronization becomes the **Virtual Last Member** for cleanup purposes.

Virtual Last Member is:

- a restricted, one-time cleanup responsibility;
- not active membership;
- not permission to edit expenses, settlements, members, invitations, or balances;
- limited to acquiring the existing fenced terminal cleanup lease after all eligible acknowledgements are present; and
- subject to the same idempotency, authorization, lease, and tombstone checks as any other cleanup actor.

The authoritative terminal tombstone remains after descendant cleanup and preserves retired group identity, terminal provenance, historical UID sets, and no-republication state.

Required historical cloud data is retained indefinitely until the relevant final acknowledgement. There is no fixed expiry. Once all eligible removed members are acknowledged, descendant cleanup may proceed according to the approved retention and tombstone policy.

Re-invitation is forbidden while the previous membership’s final synchronization is incomplete. Re-invitation must preserve the historical member-slot identity and original departure provenance.

## 6. Local archive, removal, and recovery

Former-member local removal requires no new settlement and no renewed active membership.

A user may:

- archive a read-only local history; or
- remove the local group copy through an explicit local-removal workflow.

Android Keep Ledger:

- preserves personal financial records;
- detaches group linkage from those records;
- preserves the approved historical context; and
- performs no unrelated personal-ledger mutation.

Android Complete Deletion:

- requires a current impact preview and explicit confirmation;
- removes only verified group-linked postings;
- recalculates affected local accounts/debts;
- preserves unrelated personal records; and
- resumes idempotently after interruption.

Web local removal affects only the Web-local group copy. It does not mutate Android personal financial records or imply that the Web can execute Android-only personal-ledger transformations.

If history is unrecoverably incomplete, local removal is permitted only with an explicit warning describing the retained uncertainty. Local removal must not silently erase outstanding finalization responsibilities.

Normal pending operations remain eligible for synchronization; temporary connectivity failures retain retry behavior and recoverable conflicts retain their resolution flow. After authoritative cloud absence or confirmed membership termination, exceptional local removal requires explicit discard confirmation when unresolved operations remain. Before confirmation, the UI lists the unresolved count and safe details such as operation type, description and amount where available, explains that local discard does not reverse committed cloud transactions, and permits cancellation without changing records. The deletion journal records consent, operation IDs, original statuses, disposition reason and selected mode before destructive execution. After confirmation, payloads may be purged while diagnostic IDs and disposition metadata remain in the account-scoped tombstone; discarded operations are never retried, republished or marked synchronized. This local disposition does not erase later final-synchronization responsibilities.

For a published group, server-authoritative not_found under the existing authorization rules permits safe missing-cloud recovery. Permission denial, revoked membership, terminal state, and network failure are distinct outcomes and must not be treated as not_found. Local removal writes an account-scoped tombstone before final purge and prevents restore, discovery, outbox retry, and publication from recreating the group.

## 7. Financial and accounting safeguards

- All group amounts remain integer paise.
- Voluntary departure and involuntary removal require zero outstanding balance for the affected member.
- Settlement records are not manufactured solely to satisfy departure.
- Terminal closure may discard group obligations after warning without synthetic settlements.
- Personal-ledger changes are never a substitute for group-balance validation.
- Keep Ledger and Complete Deletion operate only on verified group-linked records.
- An interrupted personal-ledger or group-purge journal is resumed idempotently.
- No failed attempt may partially erase unrelated personal records.
- Historical attribution uses stable member IDs, not active-roster membership.
- Former-member historical resolution never grants active mutation permission.
- Canonical client validation protects departed-member payer/split allocations and settlement financial facts, including soft deletion and later re-invitation periods, while allowing unrelated active financial mutations.
- Expense wire records carry an immutable stable-slot allocation index; Rules preserve the financial facts for indexed departed slots without iterating payer/split maps or calculating balances. Canonical application capture remains authoritative for completeness, reconciliation and digests.
- Phase 001B.2 settlement history protections are owner-accepted. The finalized trusted-group policy resolves the earlier server-side completeness blocker by assigning exhaustive retrieval and verification to the canonical application. Protection chunks, the committed manifest, membership revocation, financial revision, receipt and durable notice are bound in one atomic operation.

## 8. Security and resource boundaries

The implementation must reuse the existing repositories, IndexedDB stores, outbox, synchronization bridge, financial revision model, receipts, journals, tombstones, and terminal cleanup leases.

It must not add:

- parallel repositories or outboxes;
- privileged client credentials;
- permanent listeners;
- periodic polling;
- redundant synchronization writes;
- profile-mobile synchronization;
- a new paid backend or Cloud Function solely for lifecycle cleanup; or
- broad authorization that treats historical members as active members.

Any Firestore rule, schema, retention-record, or cleanup authorization change requires the phase-specific owner approval defined by TASK_001B. No legacy migration or historical backfill is part of the clean-start implementation.

## 9. Required implementation evidence

Before Task 001B implementation can close, evidence must separately establish:

- active-to-left voluntary departure;
- active-to-removed involuntary removal;
- automatic removed-to-left final synchronization for the protected member-specific set;
- protected payer amounts, split allocations, settlements, zero-balance boundary, attribution, receipt proof, and durable local persistence;
- no mutation, deletion, reversal, or new participation involving protected departed-member allocations;
- later unrelated records are neither exposed nor required for final synchronization;
- idempotent acknowledgement and interruption recovery;
- multiple removed members and concurrent acknowledgements;
- multiple devices sharing one UID;
- account switching and obsolete backup restoration;
- re-invitation gating;
- Virtual Last Member cleanup;
- missing-cloud local recovery;
- normal retry/resolution and exceptional local-removal explicit-discard disposition;
- Android Keep Ledger;
- Android Complete Deletion; and
- Web-local removal with Android personal-ledger isolation.

This policy is authoritative for the trusted-group implementation and does not authorize Phase 001B.4 or later work.

## 10. Simplified member-specific protection decision

The owner-approved scope is member-specific financial protection, not immutable storage of every unrelated financial revision. The implementation retains only the protected data required for each involuntarily removed authenticated member, with stable IDs, the removal boundary, original provenance, receipt/causal digests, and acknowledgement state. A bounded chunked representation is permitted when one document cannot hold the protected set.

A member-protection record is lifecycle data, not a second repository or synchronization engine. It is readable only by the removed UID after commit, does not grant shared mutation rights, and remains until the later acknowledgement and terminal cleanup policy permit deletion. The canonical app is the sole authority for exhaustive pagination, completeness, balance reconciliation and digest verification; Firebase enforces authentication, active-editor authorization, structural shape, generation binding, revision fencing, atomic cross-document references and committed-record immutability. The final schema is designed directly for clean-start deployment; no migration, historical backfill, mixed-version reader or legacy membership conversion is required.

