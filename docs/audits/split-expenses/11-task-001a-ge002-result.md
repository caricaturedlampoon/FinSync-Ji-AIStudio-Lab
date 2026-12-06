# Task 001A GE-002 — Cross-platform departure and last-member closure audit

## Result

GE-002 is **NOT REPRODUCED**. Under the required clean precondition, the four empty-group scenarios and four equivalent settled-history scenarios completed through the actual repository, outbox, publication, reconciliation, eligibility, and terminal-closure services. No receiving client generated an unintended outbound operation, no stale checkpoint remained, and no Android/Web orchestration difference was observed. This is a service-level classification; mounted Android/Web orchestration remains unverified.

The owner-observed Android-first/Web-blocked case was not reproduced when both clients began with zero balances, empty outboxes, and synchronized checkpoints. A pending synchronization operation remains a legitimate deletion guard; the prior GE-001 evidence establishes that separate blocked state and remains classified independently.

## Harness and isolation

- Harness: [11-task-001a-ge002.audit.ts](11-task-001a-ge002.audit.ts).
- Final run: exit code 0; isolated project `demo-finsync-task001a-ge002`; Auth `127.0.0.1:9099`; Firestore `127.0.0.1:8085`; emulator shutdown clean.
- Final run suffix: `6e3fb09580`.
- Each scenario used a fresh A/B pair with independent Firebase Auth instances and independent IndexedDB repository names. A is the Android-labeled client; B is the Web-labeled client.
- Application services used: invitation claim/join persistence, group publication, `publishExpenseOperation`, group/member/settlement publication, outbox worker, manual synchronization, revision reconciliation, eligibility evaluation, `initiateLastMemberCloudClosure`, and `executeSequencedGroupClosure`.
- Emulator-admin REST reads were used only to observe cloud state after the departing user correctly lost access. No production project or data was contacted.

## Scenario matrix

| Scenario | Creator | Departing client | History | Result |
|---|---|---|---|---|
| creatorA_departA_empty | Android | Android | zero transactions | PASS |
| creatorA_departB_empty | Android | Web | zero transactions | PASS |
| creatorB_departA_empty | Web | Android | zero transactions | PASS |
| creatorB_departB_empty | Web | Web | zero transactions | PASS |
| creatorA_departA_settled | Android | Android | 10,000 paise expense; 5,000 paise settlement | PASS |
| creatorA_departB_settled | Android | Web | same settled history | PASS |
| creatorB_departA_settled | Web | Android | same settled history | PASS |
| creatorB_departB_settled | Web | Web | same settled history | PASS |

The settled fixture was created through the actual repository/publication path and reconciled to zero balances before departure. Its financial revision was 2 before departure and 3 after the departure commit. Empty groups advanced from no financial revision/zero checkpoint to revision 1/checkpoint 1.

## Transition evidence

Every scenario captured the required operation and state fields in the harness JSON digest:

1. **Synchronized preflight**
   - Local outbox pending/failed counts were 0/0.
   - Both members were active and locally/cloud synchronized.
   - Financial checkpoints were 0 for empty groups and 2 for settled groups.
   - Eligibility was true with zero self balance, two active authenticated members, and no unresolved conflicts.

2. **Local departure commit**
   - Exactly one pending `group.leave` operation was present.
   - The record included operation ID, entity/type, originating UID, pending status, and null error.
   - The departing local member became `left` with pending sync status; the cloud member remained active until publication.
   - Eligibility correctly changed to a legitimate pending-sync blocker: `pendingCloudOutboxCount=1`, with reconciliation still true.

3. **Published departure**
   - The same operation was acknowledged; pending and failed counts returned to 0/0.
   - Cloud membership removed the departing UID from `memberUIDs` and added it to `departedMemberUIDs`.
   - Cloud financial revision advanced exactly once: 0→1 for empty and 2→3 for settled history.
   - The departing client’s direct cloud read became `permission-denied`, as expected after membership revocation. Emulator-admin observation confirmed the root and both member documents remained present; this was not a missing-cloud condition.

4. **Receiving-client reconciliation**
   - The remaining client reconciled the server revision and local revision/checkpoint to the same value.
   - The remaining client generated **zero** outbound operations in all 8 scenarios.
   - A follow-up manual sync returned `ok=true`, `pushedCount=0`, `pendingCount=0`, and `failedCount=0`.
   - No stale financial checkpoint or membership mutation was observed.

5. **Last-member closure**
   - The remaining client’s eligibility became `terminal_close`, with zero balance, one active authenticated member, no pending/rejected operations, no unresolved conflicts, and `isLastActiveAuthenticatedMember=true`.
   - The actual sequenced closure completed with journal stage/status `COMPLETED/completed`, cloud closure confirmed, one cleanup callback, local group absent, and one local tombstone.
   - Cloud root remained as the approved terminal/deleted record: `isTerminal=true`, `isDeleted=true`, `deletionStatus=terminal`, remaining UID in `memberUIDs`, and departed UID in `departedMemberUIDs`. This is terminal closure, not administrative hard deletion.

## Findings

### GE-002 — NOT REPRODUCED

There is no evidence in this focused run that receiving a member departure creates an outbound operation, leaves a stale synchronization checkpoint, or behaves differently for Android versus Web labels or creator role. Both departure directions and both creator roles passed with empty and settled histories.

The pending operation observed immediately after a user taps Leave is expected durable outbox behavior. The deletion guard correctly blocks while that operation is pending, then permits the next lifecycle step after acknowledgement and reconciliation. A separate pre-existing durable pending operation can legitimately keep closure blocked; that is the already documented GE-001 state, not a GE-002 defect.

The observed platform difference therefore remains an owner-observation gap, not a confirmed or suspected defect from this audit. No application correction is authorized.

## Reused evidence and remaining gaps

- GE-001 remains a **CONFIRMED DEFECT**: the ordinary shared Android/Web flow lacks a user-visible local-only recovery route for a published group whose cloud records are verified missing while durable synchronization remains pending. This GE-002 run did not alter that classification.
- Actual personal-ledger preservation is covered by the focused recovery evidence in [07-task-001a-recovery-result.md](07-task-001a-recovery-result.md). This GE-002 harness used `keep_ledger` and verified the sequenced cleanup callback received the known expense/settlement IDs, but did not repeat the personal-database integration audit.
- Mounted Android UI and authenticated browser runtime were not run; the four platform labels exercised the shared application service paths, not physical UI rendering.
- The existing 393 passing tests and latest 19/19 emulator result were not repeated.
- No application source, dependency, Firebase rule, Android, website, production, commit, or push change was made.
