# Evidence Index

## Authoritative state

- `main` / `62a0112cde8a867dad4f2d7318f150457b7ff125`.
- Remote verified as `https://github.com/caricaturedlampoon/FinSync-Ji-Unified.git`.
- Phase 001B.1 implementation is accepted; physical Android/authenticated Web acceptance is deferred to Phase 001B.6. Phase 001B.2 implementation and isolated emulator verification are owner-accepted (22/22 plus 3/3); no production rule deployment, dependency, release, commit, or push change. Phase 001B.3 implementation is present pending owner acceptance.

## Exact controlled run

- Harness: [06-task-001a-exact-fixture.audit.ts](06-task-001a-exact-fixture.audit.ts).
- Result: [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md).
- Isolated project: `demo-finsync-task001a-exact`.
- Endpoints: Auth `127.0.0.1:9099`; Firestore `127.0.0.1:8085`.
- Result: exit code 0; clean emulator shutdown.
- Fixture: two groups, A/B authenticated, C/D/E invited-only, 25 initial expenses per group.
- Exact financial fixture and equal-split paise reconciliation: PASS.
- Exact-run lifecycle classifications: corrected to PASS/PARTIAL/NOT EVIDENCED; see result report.

## Focused recovery run

- Harness: [07-task-001a-recovery.audit.ts](07-task-001a-recovery.audit.ts).
- Result: [07-task-001a-recovery-result.md](07-task-001a-recovery-result.md).
- Isolated project: `demo-finsync-task001a-recovery`; Auth/Firestore loopback only.
- Result: exit code 0; clean emulator shutdown.
- Fixture precondition: 5 members, 2 authenticated, 3 invited-only, published; owner and Bob indexes present.
- Administrative deletion: recursive emulator admin deletion removed 15 group descendants and the terminal root/tombstone; no production access.
- Recovery: older published backup restored locally, actual cloud `not_found`, actual owner-index `deleteDoc`, no republication.
- Classification: revoked membership `permission-denied`, missing root `not_found`, unreachable endpoint `network_error/unavailable`.
- Persistent sync blocker: two closure attempts remained blocked with stable pending count.
- Personal ledger: actual settlement attribution, existing-transaction linking/unlinking, and generated-posting removal preserved the personal cashflow.

## Phase 001B.1 implementation result

- Result: [15-task-001b-phase-001b1-result.md](15-task-001b-phase-001b1-result.md).
- Shared Android/Web local-removal orchestration now distinguishes authoritative not_found, permission denial, terminal state and connectivity failure.
- Historical active/removed/left member resolution, actorMemberId provenance, deletion journal recovery metadata, explicit unresolved-operation discard consent, diagnostic account tombstones and no-republication handling are implemented.
- Focused combined regression set: 32/32 PASS; Delete Group component test: 1/1 PASS. Earlier 29/29, 1/1, 5/5 counts overlap and are not summed.
- Isolated recovery emulator rerun: PASS, exit code 0, demo-finsync-task001a-recovery, loopback Auth/Firestore.
- Physical Android and authenticated browser verification remain NOT RUN and are deferred to Phase 001B.6. GE-002 remains NOT REPRODUCED. Phase 001B.3+ remain on hold.

## Phase 001B.2 historical financial protection

- Harness: [16-task-001b-phase-001b2.audit.ts](16-task-001b-phase-001b2.audit.ts).
- Result: [16-task-001b-phase-001b2-result.md](16-task-001b-phase-001b2-result.md).
- Client regression: 18/18 focused tests PASS; no broad financial workload repeated.
- The baseline limit failure was reproduced on authenticated reversal. The emulator identified receipt creation and pinpointed the settlement revision proof. The revised Rules assign editor authorization to the group, historical facts and shape to the head, and causal and revision binding to the receipt.
- Final isolated acceptance matrix: **22/22 PASS** on demo-finsync-task001b2. Creation, update, confirmation, rejection, reversal, soft deletion and changes involving eligible participants in groups with a departed member succeeded.
- Protected amount and createdAt changes, participant reassignment, newly departed participation, each incomplete write combination, stale predecessor/revision, mismatch and duplicate receipt writes were denied. Cloud and local paise balances, revision/receipt integrity and outbox acknowledgement were checked.
- Re-invitation and original-slot claim preserved the historical boundary. The owner accepted Phase 001B.2 implementation and isolated emulator verification, including the 22/22 matrix and 3/3 coverage replay.
- Expense payer/split protection remains canonical-client enforced; Firestore rules cannot inspect the existing array-of-map allocation payload or recompute its digest. Member Protection Record and generation fencing remain Phase 001B.3.

## Phase 001B.3 Member Protection Record

- Result: [17-task-001b-phase-001b3-result.md](17-task-001b-phase-001b3-result.md).
- The owner-finalized trusted-group policy resolves the former server-side completeness blocker. The canonical application performs exhaustive deterministic pagination, receipt/digest verification, bounded chunk staging and revision recheck; Firebase does not run a second financial verification engine.
- Runtime implementation: `memberProtection.ts`, `groupPublication.ts`, `expenseWire.ts`, domain membership-generation fields, and local Firestore Rules for manifests/chunks, allocation indexes, generation binding and atomic removal notices.
- Focused verification: authenticated demo-finsync-isolated integration 19/19 PASS on loopback Auth/Firestore, including lifecycle removal/notice, re-invitation, access isolation, settlement authorization, terminal cleanup, Stage 1 publication, the existing 60-operation financial workload and paise reconciliation. Group publication regression is 8/8 PASS after correcting the outdated provenance assertion; expense wire is 3/3 PASS and Rules variant is 2/2 PASS.
- The recorded 19/19 lifecycle run did not prove successful capture/finalization because its cloud-deletion-disabled branch intentionally denied removal. With the enabled flag, the same authenticated path first failed at the missing-manifest read (L1411); after the narrow missing-document read correction, the standalone capture harness remains BLOCKED at 0/1 on a null-evaluation denial at manifest create (L1417), despite verified manifest data, owner profile and active target member. The compact coverage report shows the create branch reaches state, manifest, member-existence and member-field nodes. Temporary `debug()` probes confirmed authentication/editor evaluations but did not localize the null; a clause-level probe exceeded the Rules ten-local-variable limit. Probes were removed. No legitimate create/denial pair, A–H results or exact payload headroom is evidenced. Phase 001B.2 accepted evidence 22/22 plus 3/3 is reused.
- Phase 001B.4+ remain on hold.

## Supporting evidence retained

- [05-task-001a-current-emulator-run.md](05-task-001a-current-emulator-run.md): prior isolated 19/19 run; not repeated.
- Prior focused unit/emulator evidence: 393 passing tests and recovered 287/287, 101/101, and 28/28 logs; overlapping counts are not summed.
- [01-financial-fixture.md](01-financial-fixture.md) and [02-sync-convergence.md](02-sync-convergence.md): exact fixture and convergence detail.
- [03-lifecycle-recovery-deletion.md](03-lifecycle-recovery-deletion.md): corrected lifecycle disposition and focused recovery result.
- [08-task-001a-user-purge-path-result.md](08-task-001a-user-purge-path-result.md): shared Android/Web action-path trace, focused 19/19 integration run, and GE-001 classification.
- [09-task-001a-bidirectional.audit.ts](09-task-001a-bidirectional.audit.ts) and [09-task-001a-bidirectional-result.md](09-task-001a-bidirectional-result.md): independent A/B bidirectional financial synchronization, conflict recovery, offline reconnect, duplicate delivery, convergence, receipts, revisions, outbox integrity, and group isolation.
- [10-task-001a-financial-diversity.audit.ts](10-task-001a-financial-diversity.audit.ts) and [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md): supported split-method diversity, multi-payer/selected/invited-only allocations, paise reconciliation, mutation history, settlement variants, personal-ledger boundary, and policy-rejected operations.
- [11-task-001a-ge002.audit.ts](11-task-001a-ge002.audit.ts) and [11-task-001a-ge002-result.md](11-task-001a-ge002-result.md): four empty and four settled Android/Web departure scenarios, both creator roles, membership reconciliation, zero receiving-client outbound delta, revision/checkpoint convergence, eligibility guards, and terminal closure; classification corrected to NOT REPRODUCED, with mounted orchestration unverified.
- [12-task-001a-ge003-result.md](12-task-001a-ge003-result.md): owner-provided mounted Android Keep Ledger/Complete Deletion evidence, shared Android/Web source trace, confirmed former-member identity-resolution defect, stale departure metadata analysis, personal-ledger safety classification, and regression requirements.
- [13-group-lifecycle-policy-architecture-audit.md](13-group-lifecycle-policy-architecture-audit.md): consolidated approved-policy versus implementation audit, lifecycle and financial matrices, state transitions, offline-removal sequence, defect/gap register, FRSA conflicts, and proposed Task 001B policy revisions.
- [14-task-001b-final-historical-sync-virtual-last-member-feasibility.md](14-task-001b-final-historical-sync-virtual-last-member-feasibility.md): revised feasibility audit for member-specific protected financial history, automatic removed-to-left acknowledgement, Virtual Last Member cleanup, Firestore authorization, resource impact, migration, and focused regressions; the earlier all-revision retention conclusion is retained as superseded evidence.
- [README.md](README.md): concise audit navigation.

## User-action finding

- [08-task-001a-user-purge-path-result.md](08-task-001a-user-purge-path-result.md) classifies GE-001 as a **CONFIRMED DEFECT**: the ordinary shared Android/Web delete path cannot invoke a safe local-only purge for a previously published group with verified missing cloud records and durable pending synchronization.
- The normal synchronization guard is expected behavior; the missing user-visible recovery route is the defect.

## Remaining gaps and exclusions

- Financial split-method diversity is PASS in the dedicated isolated run; it did not repeat the exact 50-expense fixture.
- Mounted Android UI is PARTIAL for GE-003 from owner-provided evidence; authenticated browser runtime remains NOT RUN. Source tracing is not a substitute for mounted Web evidence.
- No physical Android/AVD, APK/AAB, production Firebase, Hosting, deployment, or measured production consumption claim.
