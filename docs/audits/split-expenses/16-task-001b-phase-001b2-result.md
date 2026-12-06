# Task 001B.2 — Settlement Authorization Architecture Correction

- Date 2026-12-06
- Status **Owner-accepted implementation and isolated authenticated emulator verification**
- Scope Firestore Rules, focused audit harness and documentation

## Reproduced failure

The original Rules accepted settlement creation, but a canonical reversal stopped with cloud head revision 1 instead of 2. The live loopback replay failed at the same assertion as the prior run. The saved emulator stack identified receipt creation at the former line 1688 and pinpointed line 563 in `settlementRevisionMatches` as the expression where evaluation exhausted the 1,000-expression ceiling. The root and head also appeared in the rejected transaction diagnostics.

The head rule checked for a fresh receipt, active-editor registration, head revision progression and historical participant protection. The receipt rule separately rechecked active-editor registration, head revision and historical participant protection before comparing the proof and validating the update shape and recorder provenance. On a normal two-participant update, each historical predicate read the participant documents, and each eligibility predicate then repeated the lookups with `exists` and `get`. The editor predicates reread the group/profile and, for non-owners, the roster index. These are repeated calls in the source path. The emulator may cache document accesses, so these calls do not establish separate billed reads or a cost per predicate. The budget diagnostic identifies where evaluation stopped, while the source identifies the duplicated work that preceded it.

## Transaction and invariant ownership

The indexed repository validates active actor and participant eligibility, historical facts, integer-paise balances and settlement caps before atomically persisting a hashed settlement snapshot and its outbox operation. The worker leases and publishes the operation, then acknowledges it locally after successful delivery. Publication checks a pre-existing receipt for idempotency, validates the current head/base revision and predecessor, recomputes the snapshot and causal envelope hashes, and rechecks shared balance eligibility for confirmed, non-deleted settlements. The Firestore transaction fences that check on the group financial revision and commits the head, receipt and revision together.

| Owner | Checks |
|---|---|
| Group update | The pre-write group is active and the Google-authenticated actor is a registered group member with editor authority. Only the financial revision and operation ID can change on the settlement branch. The revision increments by one and references a fresh receipt for that uploader. |
| Settlement head | Validates shape and recorder provenance. An update preserves stable identity, both participants, creation timestamp, currency and classification. Reads each participant slot once for eligibility or pre-departure/re-invitation protection. A protected head retains amount, status and confirmation, rejection, reversal and deletion timestamps. A new or eligible unprotected head uses active or pending slots. Requires a fresh settlement receipt naming this exact head. |
| Settlement receipt | Creation-only and tied to the uploader and request time. Verifies the head and group before/after transitions, operation/entity IDs, digest agreement, shared proof, head revision, immediate predecessor and causal ancestry. The receipt's financial revision is required and equals the new group revision. |

The head's receipt lookup uses its own operation ID, and the looked-up receipt must name the head's settlement ID. The receipt in turn requires that exact head to advance, and that the root advance with the same operation ID. The group requires the fresh receipt at its new operation ID. Receipt updates are denied. Group creation, ordinary edits, membership join or transfer, terminal closure and cleanup each exclude financial revision changes from their permitted shape, so none can stand in for the authorized settlement revision update. Member departure binds its own receipt type. Terminal cleanup and existing hard-delete checks remain in place.

No settlement application or wire-schema change was needed. Canonical application code remains responsible for balances and digest recomputation. Firestore compares committed metadata and enforces atomicity and historical facts, with the existing trusted-group modified-client overpayment limitation. Expense allocation protection remains canonical-client enforced.

## Focused verification

**22/22 PASS, exit 0.** Each scenario used a new published group, its own IndexedDB repository, and authenticated Google-emulator users. Negative writes were built from server-confirmed heads and revisions with the canonical snapshot digest and causal envelope. They were sent through an authenticated Firestore batch without enqueueing rejected operations. Where a metadata test intentionally breaks an invariant, the harness first verifies the otherwise consistent fields. The invalid-predecessor probe recomputes its envelope after substituting the parent.

| Scenario | Verified result |
|---|---|
| Creation and duplicate delivery | Confirmed entry committed once. Replaying the canonical operation returned through the receipt, and attempting a second commit with the same receipt ID was denied. |
| Permitted update, confirmation, rejection, reversal and soft deletion | Independently committed through the repository and outbox with expected head revision and status, exact group revision advance, matching receipt/proof and local acknowledgement. |
| Eligible participants with a departed member in the group | Creation and rejection for other eligible slots succeeded after Bob's departure. |
| Protected amount and historical createdAt | The canonical repository rejected the protected amount edit. Complete atomic writes with a protected amount change or new creation timestamp were independently denied. |
| Re-invitation and authenticated claim | The original UID reclaimed the stable slot. Departure and re-invitation timestamps survived the claim. A later attempt to change the protected historical amount was denied. |
| Reassignment; participation by left or removed members | Denied with current group revision, head proof and correctly shaped receipt. |
| Incomplete atomic writes | All three singleton and all three two-write combinations were denied. |
| Invalid predecessor, stale group revision and mismatched receipt digest | All denied with no committed side effects. |

The harness checks independently expected balances against the local IndexedDB projection and a projection of server-decoded expense and settlement documents. The open fixture is Alice +10,000 paise, Bob −10,000 paise and Carol 0, with a zero-sum total. Confirmation restores all three to zero. Reversal and soft deletion restore the open balance. Denials retain the same group document, head, receipt state and authoritative balances; the rejected probes leave the outbox empty.

The emulator runs used `demo-finsync-task001b2`, Auth `127.0.0.1:9099`, Firestore `127.0.0.1:8085` and Android Studio JBR. With the emulators running, set `GCLOUD_PROJECT`, `FIREBASE_AUTH_EMULATOR_HOST`, `FIRESTORE_EMULATOR_HOST` to those values and `FINSYNC_EMULATOR_CLOUD_DELETION_ENABLED=true` for the enabled lifecycle fixtures, then run:

    .\node_modules\.bin\tsx.cmd docs/audits/split-expenses/16-task-001b-phase-001b2.audit.ts

The earlier focused canonical client result remains **18/18 PASS**. Repository-wide `tsc --noEmit` still reports errors in earlier audit harnesses and produced no diagnostics for the updated Phase 001B.2 harness. Android/Web builds, mounted/physical tests, production deployment and measured production resource use were **NOT RUN**.

## Rules limits and resources

- The revised matrix completed within the emulator's expression budget. The negative harness asserts permission denial and rejects an expression-budget or document-access-budget diagnostic. Intentionally incomplete requests can still report a generic null-value diagnostic when a required companion document is missing.
- The Rules source has at most six document access calls for the head, five for receipt creation and six for a group revision by a non-owner, before cache reuse. This is 17 calls in the three-write path and at most six per operation, below the documented 20/10 limits. The longest custom-function chain in the three settlement write predicates is four calls, below the documented depth of 20. These are source-path bounds and do not measure production reads.
- A fresh diagnostic replay passed **3/3** and returned HTTP 200 from the Rules coverage endpoint. The settlement head update predicate returned true for the reversal and false for both protected mutations. In aggregate, the stable-facts predicate returned false once and the participant/history predicate returned false once, while the settlement receipt/proof and group-revision predicates recorded successful evaluations without false results. This distinguishes the intended head denials from receipt, revision or budget failures.
- Coverage reports aggregate expression outcomes across requests. The earlier combined runs also exceeded the coverage endpoint's response size limit, and the small replay supplies no per-request expression total. Exact remaining expression headroom is not established. See [Firestore Rules limits](https://firebase.google.com/docs/firestore/security/rules-structure#security_rule_limits) and [emulator coverage](https://firebase.google.com/docs/emulator-suite/connect_firestore#visualize_security_rules_activity).
- The existing three financial writes are retained. This correction adds no routine application reads or writes, listeners, polling, collections, dependencies or services.

## Files and acceptance

- [firestore.rules](../../../firestore.rules) and [focused harness](16-task-001b-phase-001b2.audit.ts).
- [Task specification](../../tasks/TASK_001B.md), [architecture](../../../ARCHITECTURE.md), [lifecycle policy](../../GROUP_LIFECYCLE_POLICY.md), [evidence index](04-evidence-index.md), [handoff](../../../DEVELOPMENT_HANDOFF.md), and this result.
- **Owner-accepted** based on the 22/22 authenticated scenario matrix and 3/3 coverage replay. The shared Rules correction requires separately authorized deployment. Earlier shared-source work retains its build and physical acceptance gates. Phase 001B.3 was separately authorized and has its own [feasibility result](17-task-001b-phase-001b3-result.md).
