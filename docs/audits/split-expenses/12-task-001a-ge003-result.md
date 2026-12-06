# Task 001A GE-003 — Former-member local removal after departure

## Result

**GE-003 is a CONFIRMED DEFECT in the shared Android/Web local-removal path.** After a published-group departure has been acknowledged, the repository correctly classifies the former member as eligible for local_remove, but the Keep Ledger execution path still requires an active-member identity. The former member remains in the local historical roster with status=left, yet the UI resolver returns no viewer and aborts before the personal-ledger callback or local purge.

The defect is not a cloud republishing or ordinary synchronization failure. It is a historical-member identity/projection mismatch in the local removal orchestration.

## Evidence and scope

- Existing GE-002 service evidence is preserved: eight isolated scenarios passed and remains classified NOT REPRODUCED; it does not establish mounted Android/Web orchestration.
- Additional owner-provided mounted Android evidence exercised both deletion modes after successful departure:
  - Keep Ledger displayed: “The current account could not be matched to a group member; Keep Ledger was not started.”
  - Complete Deletion displayed the same visible error.
  - Complete Deletion first produced a successful personal-ledger impact preview with four linked transactions: three shares and one payment; zero debt contacts affected; projected account-balance adjustments of ₹300 and ₹200.
- The Android Studio device was not available for a second capture during this audit turn. The Android observations above are recorded as owner-provided mounted evidence; the Web UI remains source-traced, not mounted-runtime evidence.
- No application source, dependency, Firebase rule, production, APK, commit, or push change was made.

## Actual path traced

| Stage | Android/Web implementation | Finding |
| --- | --- | --- |
| Departure | GroupDetailView calls leaveGroup(group.id, currentMemberId); the shared hook persists repo.leaveGroup, then uploads group.leave | PASS for the observed acknowledged departure |
| Local eligibility after departure | evaluateGroupDeletionEligibility finds selfAnyMember by UID even when it is no longer active, recognizes status=left with no unconfirmed leave, and returns actionType: local_remove | PASS; the repository has the intended recovery classification |
| Modal preparation | DeleteGroupModal calls eligibility and then the real computeModeBImpactPreview callback | PASS; the four-entry/₹300/₹200 preview proves the local ledger callback can read the linked records without active cloud membership |
| Keep Ledger submit | deleteGroupWithMode enters executeSequencedGroupClosure; the real hook callback reads the local group snapshot, calls getGroupViewerMember, and throws before applyGroupDeletionToPersonalLedger | FAIL / confirmed defect |
| Complete Deletion preview | computeModeBImpactPreview uses the personal-ledger callback and deterministic group-linked transaction IDs; it does not resolve a group viewer | PASS for preview |
| Complete Deletion submit | Current shared source has no path that emits the Keep Ledger literal from the remove_ledger branch. It invokes the actual personal-ledger apply callback and later verification instead | The same visible message is not independently explained by current source; stale modal error or a runtime/source mismatch remains to be isolated |
| Purge and tombstone | These stages occur only after the personal-ledger stage and verification; the Keep Ledger identity error occurs before them | No local group purge or tombstone was reached by the failed Keep Ledger action |

## Affected source locations

- `src/hooks/groupExpenseUiRepository.ts:34-41` — `getGroupViewerMember` filters to active members.
- `src/hooks/useGroupExpenses.ts:303-311` — `getActorContext` omits `actorMemberId`.
- `src/hooks/useGroupExpenses.ts:1087-1142` — `deleteGroupWithMode` and the Keep Ledger callback; identity failure occurs before the personal-ledger callback.
- `src/groupExpenseRepository/indexedDbRepository.ts:2738-2805` — former-member `local_remove` eligibility and pending-sync exclusions.
- `src/services/firebase/groupPublication.ts:363-377` — departure revision and `departedMemberUIDs` cloud mutation.
- `src/services/firebase/groupRevisionReconciliation.ts:113-127, 191-229` — active-membership gate and checkpoint application.
- `src/components/debts/DeleteGroupModal.tsx:50-83, 520-548` — preview/submit handlers and `Leave & Keep Ledger` label fallback.
- `src/context/AppContext.tsx:5697-5810` — actual personal-ledger preview and apply callbacks.

## Exact root causes

### 1. Active-only viewer resolver is used for a former member

src/hooks/groupExpenseUiRepository.ts filters members to status === active before matching the authenticated UID. A departed member with retained historical identity and status=left therefore resolves to undefined.

src/hooks/useGroupExpenses.ts then treats that absence as fatal in the Keep Ledger callback:

1. read local group history;
2. resolve the viewer;
3. throw “The current account could not be matched to a group member; Keep Ledger was not started.”;
4. only after that would it call the real personal-ledger callback.

This is the direct blocker. The stable member ID and account UID are still locally present, so historical local removal does not need an active-membership resolver.

### 2. Departure metadata is not sufficient for the former client’s local projection

Cloud group.leave advances the financial revision and adds the UID to departedMemberUIDs. The former member then loses Firestore membership access. The revision reconciler rejects a former UID as not-a-member, and its active-member discovery/listener path cannot apply the post-departure root metadata to that client.

The observed stale state is therefore consistent with the implementation:

- member remains locally left, syncStatus=synced, with accountUid;
- actorMemberId is absent from departure provenance/activity because getActorContext does not receive the departure member ID;
- local departedMemberUIDs remains empty;
- local financial revision/checkpoint can remain behind or absent;
- the UI can report incomplete expense history after cloud access is revoked.

The revision change explains stale/inaccessible reconciliation, but it is not the direct Keep Ledger failure. Acknowledged local departure should permit local removal from the retained snapshot without requiring the former member to regain cloud access.

### 3. Mode wording does not reflect local_remove

The modal checks actionType === terminal_close for its final Keep Ledger button. For an already departed member, actionType is local_remove, so the label falls through to “Leave & Keep Ledger” even though no new departure should occur. The body correctly describes local-only removal, but the action label is misleading.

### 4. Complete Deletion’s identical visible error is not independently generated by the current shared branch

The exact literal appears only in the Keep Ledger branch of deleteGroupWithMode. The Complete Deletion preview is independently successful and the remove_ledger execution branch does not call getGroupViewerMember. Therefore:

- the preview evidence is a real success, not proof that deletion completed;
- the same message on the Complete Deletion screen is most consistent with stale submitError state or a stale Android runtime/source bundle;
- an independently thrown copy from the actual personal-ledger callback was not established by the available evidence.

A mounted Android rerun with logs around mode selection, submit, callback entry, and error assignment is required before attributing the Complete Deletion message to a second production path.

## Personal-ledger safety

- Keep Ledger: the exact identity failure occurs before the real applyGroupDeletionToPersonalLedger callback, before PERSONAL_LEDGER_APPLIED, before IDB group purge, and before tombstone creation. No personal financial mutation is expected from this failed attempt.
- Complete Deletion preview: the real preview callback is a dry run and does not mutate personal records. The four linked records and two projected account adjustments are evidence of preview computation only.
- Complete Deletion execution: the current source invokes the real ledger callback only after the confirmation/fingerprint gates. No before/after personal-database diff from a completed or failed physical Complete Deletion attempt was captured, so partial-modification status for that mode is NOT EVIDENCED, not assumed safe.

## GE-002 relationship

GE-002 remains NOT REPRODUCED, not a confirmed or suspected defect. The eight clean service scenarios show that a receiving active client does not generate outbound departure operations and can reconcile/close normally. GE-003 affects the departing former client after access revocation and uses a different resolver.

The findings share a departure-lifecycle theme and the same stale former-client metadata boundary, but they do not share a confirmed root cause:

- GE-002’s tested receiving-client path passed.
- GE-003’s direct blocker is the active-only historical viewer resolver.
- The missing local departure metadata and absent actorMemberId are additional correctness gaps that can make the former-client UI stale, but they were not shown to cause GE-002.

## Proposed corrections — not implemented

1. Add a historical-member resolver for local removal that accepts the retained former member (left/removed) and returns its stable member ID, while keeping the active-only resolver for new shared financial mutations and settlement authorization.
2. Pass the departure member ID into actor provenance so group.leave activity and local/cloud departure evidence retain actorMemberId.
3. Persist an acknowledged departure’s local revision/departed-UID metadata from the accepted operation or local departure projection; do not require a revoked former member to complete active-member cloud reconciliation before local purge.
4. Change the modal’s local_remove action label to “Remove from This Device” or equivalent, not “Leave & Keep Ledger.”
5. Make mode-specific error state explicit and clear it at every mode transition/submit. Add diagnostics that distinguish the Keep Ledger identity failure from a Complete Deletion ledger callback failure.

## Required regression evidence

- Empty and settled former-member groups, Android and Web wrappers, after acknowledged departure and revoked cloud access.
- Real mounted Keep Ledger action: stable former-member ID resolves, personal callback runs once, group history is retained, group stores are purged, and personal records remain.
- Real mounted Complete Deletion action: preview shows the expected linked records; confirmation invokes the real removal callback; no Keep Ledger error is emitted or retained; account balances/debts/transactions are verified before and after.
- Assert no application callback runs when identity resolution fails and no personal state changes on that failure.
- Assert actorMemberId, departure status, local/cloud revision, checkpoint, and departedMemberUIDs provenance.
- Assert missing cloud, permission denial, revoked membership, and temporary connectivity remain distinct and never trigger republication.
- Repeat with a settled history and verify no inaccessible cloud read is required for safe local removal after acknowledged departure.

## Verification classification

- GE-003: CONFIRMED DEFECT — former-member local removal cannot complete through the shared Keep Ledger path.
- Complete Deletion identical message: NOT ESTABLISHED as an independent defect path; current source points to stale error/runtime divergence, requiring mounted rerun.
- Physical Android: PARTIAL — owner-provided mounted evidence; no second device capture available.
- Web mounted runtime: NOT RUN.
- Isolated emulator service-level GE-002: PASS / NOT REPRODUCED and preserved.
- Existing 393 tests and latest 19/19 emulator result: preserved and not repeated.
