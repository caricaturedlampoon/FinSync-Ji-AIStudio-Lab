# FinSync Reliable Sync Architecture (FRSA)

**Design Discussion and Proposed Architecture**  
**Date:** 22 November 2026  
**Target Architecture Specification**

---

## 1. Purpose and Core Principle

FinSync should let every device operate independently while Firestore coordinates shared group data safely.

### Core Principles
- Local changes are persisted immediately and durably.
- Cloud synchronization is delayed, batched, retryable, and independent of the UI lifecycle.
- Devices must not blindly overwrite one another.
- Stale data must not resurrect deleted records or groups.
- Retried operations must not create duplicates.
- Unauthorized users must not access or modify shared data.

> [!NOTE]
> This is the target architecture specification. A read-only gap analysis (`FINSYNC_CURRENT_ARCHITECTURE_AUDIT.md`) evaluates the current implementation against these requirements.

---

## 2. Preserve Existing FinSync Components

Reuse existing components wherever possible:
- `IndexedDbGroupExpenseRepository`
- `getGlobalGroupRepository()`
- `useGroupExpenses` / `GroupExpenseProvider`
- Existing IndexedDB database and object stores
- Existing durable outbox (`outboxWorker.ts`, `groupSyncBridge.ts`, `repo.applyRemoteRecord()`, operation receipts, dependency ordering, tombstones, and conflict-related stores)

**Do NOT introduce:**
- A second database or repository
- A second outbox
- A second synchronization worker
- A second synchronization bridge
- A parallel source of truth

IndexedDB remains the immediate local data source for the device. Firestore is the shared cloud coordination and authorization authority.

---

## 3. Group Creation: Local Preparation First

### Phase 1 — Local Creation
1. Generate a stable group ID.
2. Generate a unique `group.create` operation ID.
3. Save group details in IndexedDB.
4. Save the creator’s membership.
5. Save the initial group version/state.
6. Queue the `group.create` operation in the existing outbox.
7. Commit the group, creator membership, and corresponding outbox operation atomically where the existing repository model permits.
8. Show the group immediately in the UI.

> *No Firestore request is required merely because a group was created.*

### Phase 2 — Local Preparation
The creator may add:
- FinSync users
- People who do not use FinSync
- Expenses
- Payers and splits
- Settlements
- Group details and other local records

Every change must be durably persisted locally immediately and queued in the existing outbox. Do not publish an unpublished group merely because local preparation occurred.

### Phase 3 — First External Sharing
When the creator chooses to share an invitation through WhatsApp:
1. Check connectivity and authenticated identity.
2. Inspect pending operations and dependencies.
3. Publish the group.
4. Publish required dependent shared records.
5. Publish the invitation only after its parent group is available.
6. Verify successful publication.
7. Only then open the WhatsApp share flow.

#### Failure Handling
- Keep all local data.
- Keep pending outbox operations.
- Do not share an invitation that cannot yet be redeemed.
- Show a clear recoverable error.

---

## 4. Post-Publication Synchronization: 30-Second Debounce

Once a group has been published, subsequent changes use a **30-second debounce window**.

### Example Timeline
- `10:00:00` – Expense added; persist locally and start timer.
- `10:00:12` – Member added; persist locally and reset timer.
- `10:00:25` – Expense edited; persist locally and reset timer.
- `10:00:55` – No further changes; eligible pending operations are batched.

### Rules
- Local persistence never waits for the timer.
- The timer only schedules cloud synchronization.
- App termination must not lose pending operations.
- The timer must not depend on a continuously running Android process.
- Persist enough scheduling/pending state to resume after app restart.
- Operations arriving during an active batch remain eligible for a subsequent batch.
- If offline, retain operations in the outbox.
- On reconnect or next eligible execution opportunity, resume pending synchronization.
- Security-sensitive actions (e.g., invitation revocation, shared group deletion) receive immediate priority.
- Respect operation dependencies and bounded Firestore batch/transaction limits.

---

## 5. Hybrid Version Model

Use three complementary levels of identity/versioning:

### A. Group Change Sequence
- Each group has a monotonically increasing shared change sequence.
- Identifies the ordered stream of changes for that group.
- Used by devices as a delta synchronization cursor.

### B. Per-Record Version
- Each shared record has its own version (expense version, settlement version, member version, group metadata version).
- Independent records can change without causing unnecessary conflicts.
- Stale incoming records must not overwrite newer local records.
- Concurrent edits to the same financial record must be detected.
- Do not silently use last-write-wins for conflicting financial edits.

### C. Operation Identity
- Every logical operation has a stable unique operation ID.
- Retries reuse the same operation ID.
- The operation payload is protected by a stable payload hash.
- Reusing an operation ID with a different payload is an integrity conflict.

---

## 6. Duplicate Prevention and Atomic Cloud Publication

Stable IDs and idempotency are required for groups, expenses, settlements, members, invitations, and other shared records/operations.

### Firestore Publication Rules
1. Atomic coordination of canonical record changes, operation receipt, change-log entries, and updated group sequence.
2. Use Firestore transactions when current state must be read and checked before writing (version preconditions, sequence allocation).
3. Verify operation ID, group ID, entity identity, operation type, payload hash, and authorization context on receipts.

---

## 7. Read Architecture: Initial Download and Delta Reads

### A. First-Time Join (Initial Snapshot)
- Complete authorized initial snapshot of the group (group details, membership records, retained expenses, payers/splits, settlements, activity history, version/deletion metadata).
- Paginated and resumable. Do not mark complete until all pages and related records are saved and validated.

### B. Existing Member Opening a Group
1. Load group from IndexedDB immediately.
2. Display local records without waiting for Firestore.
3. Read local last-applied group cursor.
4. Request changes after that cursor.
5. Validate operation identity and record versions.
6. Apply changes transactionally to IndexedDB.
7. Advance cursor only after successful commit.

### C. Cold Start
- Load local groups and transactions.
- Restore active group/account scope.
- Restore pending outbox operations and cursors.
- Do not download the full group on restart.

---

## 8. Consistent Initial Snapshot for Late-Joining Members
- Establish a snapshot boundary (e.g., sequence 105).
- Download and paginate snapshot as of that boundary.
- Save snapshot locally.
- Fetch changes after boundary, applying them in order.
- Mark initial synchronization complete only after reaching confirmed boundary.

---

## 9. Change Log and Delta Feed
- Append-only change log: `groups/{groupId}/changes/{sequenceId}`.
- Distinct responsibilities: canonical documents (state), operation receipts (idempotency), change-log entries (incremental feed), local cursors (application progress).
- Retention and compaction: keep change records long enough for expected offline periods; require fresh authorized snapshot if cursor is older than retention history.

---

## 10. Conflict Handling
- Independent changes survive without conflict.
- Concurrent edits to the same record detect base version mismatch and preserve pending user data without silent financial overwrites.

---

## 11. Deletion, Archive, and Local Retention
- **Personal archive:** affects one user's view only; never deletes the shared group.
- **Shared cloud deletion:** creates authoritative cloud tombstone (`groupId`, deletion version/sequence, deleting user, operation ID, timestamp). Stale indexes must not resurrect deleted groups.
- **Local retention:** authorized member may retain a historical copy for personal reference upon shared group deletion, scoped to the user's account and read-only.

---

## 12. Membership and Expense Security
- Membership authorization and expense participation are distinct.
- A user with group access may record an expense on behalf of another group user, including a pending member. Recording an expense must not automatically activate a pending member.
- Actor/creator, payer, split participant, and membership status remain strictly separated.

---

## 13. Local and Firestore Security
- **Local protections:** transactional writes, validation, stable IDs, account/version scoping, tombstones, conflict records, durable outbox/cursors, encryption evaluation.
- **Firestore protections:** authentication, server-side membership authorization, ownership/role validation, version preconditions, receipt validation, atomic commits.

---

## 14. Complete Group Lifecycle
1. Create group locally -> durable save.
2. Add members, expenses, payers, splits, settlements locally -> no cloud publication required yet.
3. Share invitation -> publish group and dependencies -> publish invitation -> open WhatsApp.
4. Join & download snapshot -> local work offline -> 30-second debounce batch sync -> delta synchronization -> tombstones/conflict handling.

---

## 15. Implementation Stages
- **Stage 0:** Read-only architecture gap analysis (Current Audit).
- **Stage 1:** Group creation and first publication.
- **Stage 2:** Joining and initial snapshot.
- **Stage 3:** Delta synchronization.
- **Stage 4:** Versions and conflicts.
- **Stage 5:** Tombstones and deletion.
- **Stage 6:** Security hardening.

---

## 16. Non-Negotiable Acceptance Tests
1. Create offline, force-close, restart -> persists.
2. Add members/expenses offline -> data/outbox survive.
3. Share group -> exactly one cloud group created.
4. Crash after commit before ack -> retry creates no duplicate.
5. Join from Device B -> complete historical data.
6. Join from Device C after 100+ changes -> complete history.
7. Add changes during C's download -> none missed.
8. Open existing group -> only delta records read.
9. Edit same expense offline on A and B -> conflict detection.
10. Add different expenses offline on A and B -> both survive.
11. Delete expense -> stale snapshots cannot restore.
12. Delete group -> stale indexes cannot resurrect.
13. Archive personally -> other members retain access.
14. Delete fully settled group -> permitted local copies remain.
15. Record expense with pending member payer -> succeeds without activating member.
16. Unauthorized Firestore read/write -> rejected.
17. Switch accounts -> local data isolated.
18. Interrupt download/delta -> recovery and cursor integrity.
