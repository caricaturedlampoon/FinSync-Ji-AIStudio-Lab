# Task 001A — Controlled Group Expenses Lifecycle Audit

## Owner acceptance and closure

- Status: **ACCEPTED WITH FINDINGS — CLOSED** (2026-12-05).
- The owner accepted the cumulative audit evidence with its documented limitations; this is not an unconditional PASS.
- Findings retained: GE-001 CONFIRMED DEFECT, GE-002 NOT REPRODUCED with mounted orchestration unverified, and GE-003 CONFIRMED DEFECT with partial Android evidence and Web runtime unverified.
- This task specification remains as historical audit evidence because it contains unique fixture, acceptance, and limitation context. Remediation planning continues in [TASK_001B.md](TASK_001B.md).

## Objective

Execute and evidence the outstanding controlled Group Expenses lifecycle audit against the authoritative unified repository using isolated Firebase emulators. This is an audit-only task: it verifies the approved implementation and records evidence; it does not authorize application corrections or architecture changes.

## Scope and requirements

### Exact isolated fixture

Create and record one exact fixture containing:

- Five synthetic members.
- Two authenticated users with verified Firebase identities.
- Three invited-only members.
- Two published groups.
- Exactly 25 initial committed financial transactions in each group, 50 total.
- Stable member, group, transaction, operation, and revision identifiers.
- No production Firebase project, production data, or physical-device claim.

The fixture must identify the membership role of every member, invitation state, group publication state, transaction IDs, committed counts, and the boundaries between the two groups.

### Independent financial verification

For each group, record an independently recomputed integer-paise accounting report:

- Payers and payment totals.
- Split participants and allocated totals.
- Settlements, overpayments, bank/cash, group-ledger-only, non-cash, and third-party settlement behavior where exercised.
- Per-member net balances and the group total invariant.
- A second calculation path or independently constructed expected result.
- Pre-sync and post-sync equality.
- Preservation of unrelated personal financial records and isolation from the other group.

Do not treat a client projection, a passing assertion, or a server-side balance claim as independent verification. Preserve the approved limitation that Firestore rules do not independently calculate balances and that modified-client overpayment remains an accepted risk.

### Synchronization and convergence

Using the two authenticated clients and the invited-member lifecycle:

- Publish and reconcile both groups through loopback Auth `127.0.0.1:9099` and Firestore `127.0.0.1:8085`.
- Evidence member, financial, revision, receipt, causal-ancestry, checkpoint, outbox, retry, idempotency, and conflict behavior relevant to the fixture.
- Establish full client convergence, including transaction counts, revisions, membership state, and independently recomputed balances.
- Record that no production project was contacted.
- Distinguish emulator counts and code-path estimates from production-consumption claims.
- Preserve resource efficiency: no unnecessary polling, unconditional full-history downloads, redundant sync writes, or permanent listeners.

### Normal and exceptional lifecycle

Evidence the exact fixture through normal and exceptional transitions, including as applicable:

- Group creation, invitation, membership claim, publication, edits, expense commits, settlements, sync, and revision updates.
- Offline/outbox behavior, retries, idempotency, conflict recovery, missing-ancestor or checkpoint reconciliation, and interrupted work recovery.
- Member changes and group isolation.
- Last-member closure with required zero-balance, synchronization, pending-operation, and terminal-state guards.
- Obsolete encrypted backup restoration, including tombstones, unrelated personal data, repeated older-backup restoration, and preservation of historical financial records.
- Missing-cloud-group recovery. A safety guard that refuses unsafe recreation is not recovery evidence; the run must demonstrate the approved recovery behavior or record the exact implementation limitation without relabeling it as PASS.
- Synchronization-blocked deletion with pending outbox/conflict blockers, durable deletion state, retry/recovery, and final deletion evidence.
- Administrative cloud deletion and local cleanup boundaries where the approved lifecycle requires them.

Personal financial databases, accounts, debts, transactions, and unrelated local records must remain preserved and inaccessible to the shared Firebase Group Expenses workspace.

### Authorization, security, and resource boundaries

- Use only explicit isolated `demo-*` Firebase projects and loopback emulators.
- Start only the required Auth and Firestore emulators.
- Never use the production default from `.firebaserc`, production credentials, production rules deployment, Hosting deployment, or production data.
- Preserve Firebase membership authorization, invitation binding, digest integrity, UID identity, group isolation, and trusted-group policy.
- Do not add Cloud Functions, paid infrastructure, profile synchronization, phone mapping, or new Firebase reads/listeners/writes solely for this audit.
- Do not weaken financial safeguards or change tests to force a pass.
- Do not modify application source, dependencies, Android configuration, website configuration, Firebase rules, or architecture during the audit.
- Do not build, install, release-sign, deploy, commit, push, merge, reset, or switch branches unless separately authorized.

## Authorized changes

Only audit evidence and task documentation may be changed:

- Add or update evidence under `docs/audits/split-expenses/`.
- Update `DEVELOPMENT_HANDOFF.md` with the actual checkpoint, evidence, limitations, and one next task.
- Do not modify application or test implementation.
- If the audit exposes a defect, record it as a finding and stop for owner authorization before implementation.

## Required verification and deliverables

Produce an auditable evidence package under `docs/audits/split-expenses/` containing:

1. Fixture manifest with five members, roles, identities, invitations, two groups, publication state, and exact transaction IDs/counts.
2. Independent integer-paise financial reconciliation for each group and the 50-transaction total.
3. Pre-sync/post-sync convergence report for both authenticated clients.
4. Normal lifecycle and exceptional lifecycle timeline with operation IDs, revisions, checkpoints, outbox/conflict state, and outcomes.
5. Last-member closure evidence.
6. Obsolete-backup restoration evidence, including tombstones and unrelated personal-data preservation.
7. Missing-cloud-group recovery evidence or an explicit NOT EVIDENCED/FAIL finding with the observed limitation.
8. Synchronization-blocked deletion and administrative cleanup evidence.
9. Emulator project, endpoints, startup/shutdown, and production-isolation evidence.
10. A source-to-evidence index identifying logs, test names, fixtures, and provenance.
11. Updated handoff with PASS, PARTIAL, FAIL, BLOCKED, and NOT EVIDENCED classifications kept separate.

## Acceptance criteria

Task 001A is complete only when one isolated run demonstrates the exact fixture and correlates it through all required transitions:

- Five members: two authenticated and three invited-only.
- Two published groups.
- Exactly 25 initial committed transactions per group.
- Independent financial reconciliation in integer paise with preserved personal data.
- Full multi-client synchronization and convergence.
- Normal lifecycle plus exceptional recovery and deletion behavior.
- Last-member closure.
- Obsolete-backup restoration.
- Missing-cloud-group recovery, or an explicitly approved disposition that records why the requirement cannot pass.
- Synchronization-blocked deletion and required administrative cloud cleanup.
- No production access or unauthorized source/configuration changes.
- Complete reproducible evidence sufficient for independent review.

Focused unit or emulator tests, recovered logs, a safety guard, or a partial fixture may support a finding but cannot be relabeled as completion of the exact audit.

## Existing evidence and known gaps

The current audit records under `docs/audits/split-expenses/` establish:

- Prior authoritative baseline verification.
- Prior TypeScript checks and 393 focused tests; the latest 19/19 emulator result remains preserved and was not repeated.
- A dedicated exact five-member/50-expense fixture with independent integer-paise reconciliation and separate-client convergence: PASS.
- Exact-run lifecycle classifications corrected to distinguish normal closure/terminal cleanup from persistent blocking and administrative hard-delete evidence.
- A focused isolated recovery run with actual emulator administrative hard-delete, older-backup reconciliation, missing-root classification, real membership-index cleanup, persistent synchronization blocking, and personal-ledger link preservation: PASS for that scenario.
- Financial split-method diversity: PASS in [10-task-001a-financial-diversity-result.md](../audits/split-expenses/10-task-001a-financial-diversity-result.md). The dedicated run covered all supported split methods, paise rounding, multiple payers, selected participants, invited-only allocations, edits/deletion, settlement variants, independent reconciliation, and personal-ledger boundaries without repeating the exact 50-expense workload.
- Independent bidirectional financial synchronization: PASS for the focused [09-task-001a-bidirectional.audit.ts](../audits/split-expenses/09-task-001a-bidirectional.audit.ts) run, with the result in [09-task-001a-bidirectional-result.md](../audits/split-expenses/09-task-001a-bidirectional-result.md). Two authenticated users used independent Firebase/Auth and IndexedDB contexts and originated financial mutations from both sides.
- Full UI-to-purge orchestration after missing-cloud reconciliation: FAIL for the observed GE-001 state; direct repository purge passed while the ordinary shared Android/Web flow remained blocked by durable pending synchronization and exposed no local-only recovery action.
- A historical current-checkout retry was BLOCKED before test loading by `uv_os_get_passwd returned ENOMEM`; the integrated Phase 0 diagnostic later returned `PASS`, but that does not establish the full audit.

Do not invent missing requirements, totals, identities, lifecycle results, production consumption, physical-device behavior, or authorization outcomes.

## Focused recovery audit disposition (2026-12-05)

The preserved exact fixture remains PASS: two published groups, five members per group, two authenticated users, three invited-only members, 25 initial expenses per group, integer-paise reconciliation, and separate-client convergence. The exact harness lifecycle classifications are corrected in [06-task-001a-exact-fixture-result.md](../audits/split-expenses/06-task-001a-exact-fixture-result.md): its blocker and cleanup evidence were temporary/terminal-cleanup evidence, not persistent sync blocking or administrative root hard-delete evidence.

The focused [07-task-001a-recovery.audit.ts](../audits/split-expenses/07-task-001a-recovery.audit.ts) run and [result report](../audits/split-expenses/07-task-001a-recovery-result.md) passed against `demo-finsync-task001a-recovery` with loopback Auth/Firestore only. It used actual application publication, invitation, member removal, last-member guards, backup restoration, reconciliation, index deletion, and ledger-link helpers. Emulator administrative recursive deletion removed the synthetic group descendants and terminal root/tombstone. The older published backup was reconciled as cloud `not_found` without republication; revoked membership returned `permission-denied`; an unreachable endpoint returned `network_error/unavailable`; repeated closure attempts remained blocked with a stable pending count; and the linked personal transaction remained after unlinking.

Current disposition: administrative hard-delete, missing-cloud classification/reconciliation, membership-index cleanup, persistent synchronization blocking, no republication, linked personal-ledger preservation, independent bidirectional financial synchronization, and financial split-method diversity are PASS for their focused isolated scenarios. Financial diversity evidence is recorded in [10-task-001a-financial-diversity-result.md](../audits/split-expenses/10-task-001a-financial-diversity-result.md); it used actual repository/publication services, independent paise reconciliation, supported split and settlement variants, and did not replace the exact 50-expense fixture. The bidirectional evidence is recorded in [09-task-001a-bidirectional-result.md](../audits/split-expenses/09-task-001a-bidirectional-result.md); it used distinct authenticated A/B contexts and IndexedDB repositories. The shared Android/Web action-path audit is recorded in [08-task-001a-user-purge-path-result.md](../audits/split-expenses/08-task-001a-user-purge-path-result.md), with focused deletion/recovery integration tests passing 19/19. **GE-001 is a CONFIRMED DEFECT:** when a previously published local group has verified missing cloud records and durable synchronization, the ordinary Delete Group flow has no local-only recovery action; the permanent-purge API rejects published groups. The normal synchronization guard remains expected behavior. Direct repository purge after confirmed missing cloud passed, but full UI-to-purge orchestration is FAIL for this state. Mounted Android/browser UI verification remains NOT RUN. No application correction is authorized by this audit.

## GE-002 focused departure audit disposition

The final [11-task-001a-ge002.audit.ts](../audits/split-expenses/11-task-001a-ge002.audit.ts) run completed with exit code 0 in isolated project `demo-finsync-task001a-ge002`. It used fresh independent Auth and IndexedDB contexts for A (Android-labeled) and B (Web-labeled) in four empty and four identical settled-history scenarios covering both creator roles and both departure directions.

All eight scenarios passed actual departure publication, membership reconciliation, deletion eligibility, and last-member terminal closure. The receiving client generated zero outbound operations after the departure in every scenario; revisions/checkpoints converged (empty 0→1, settled 2→3); the pending `group.leave` operation existed only between local departure and acknowledgement; and the departed client’s post-publication `permission-denied` was consistent with revoked membership while emulator-admin reads confirmed the cloud records remained. Local group purge and tombstone creation completed after terminal closure.

GE-002 is **NOT REPRODUCED**, not a confirmed or suspected defect. The owner-observed platform difference is not established by this service-level run; mounted Android/Web orchestration remains unverified. A durable pre-existing pending operation remains a legitimate synchronization blocker and is covered separately by GE-001. See [11-task-001a-ge002-result.md](../audits/split-expenses/11-task-001a-ge002-result.md). The harness used `keep_ledger` callback assertions but did not repeat the personal-database integration path already evidenced by the recovery audit.

## GE-003 focused former-member local-removal audit disposition

The focused Android evidence and shared Android/Web source trace are recorded in [12-task-001a-ge003-result.md](../audits/split-expenses/12-task-001a-ge003-result.md). After an acknowledged published-group departure, repository eligibility correctly returns `local_remove`, but the real Keep Ledger callback still calls the active-only `getGroupViewerMember` resolver. The retained `status=left` member therefore fails identity resolution before the personal-ledger callback, local purge, or tombstone stage. **GE-003 is a CONFIRMED DEFECT.**

The owner-provided Android observation exercised both modes with actual callbacks: the Complete Deletion preview succeeded with four linked transactions (three shares and one payment), zero debt contacts, and projected ₹300/₹200 account adjustments; the same visible error was then observed on both modes. Current shared source emits that literal only from the Keep Ledger branch, so independent Complete Deletion generation is NOT ESTABLISHED and requires a mounted rerun/log capture. The Android evidence is PARTIAL; Web mounted runtime is NOT RUN. No application correction is authorized.

## Completion report and retained evidence

Task 001A was accepted and closed with findings on 2026-12-05. The exact fixture, focused recovery, bidirectional synchronization, financial diversity, GE-002, GE-003, and user-action evidence remain retained under docs/audits/split-expenses/ and indexed by 04-evidence-index.md.

The accepted limitations remain authoritative: mounted Web runtime was not run; Android evidence is partial owner-provided mounted evidence; GE-002 was not reproduced at service level; Complete Deletion’s identical GE-003 error was not independently attributed; physical release, production, deployment, and measured production consumption were not established.

Remediation planning is now tracked in [TASK_001B.md](TASK_001B.md). No application correction is authorized by Task 001A closure.
