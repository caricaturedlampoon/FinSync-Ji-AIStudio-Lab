# Task 001A — Exact Fixture Audit Result

## Run identity

- Date: 2026-12-05.
- Command: `firebase.cmd emulators:exec --only auth,firestore --project demo-finsync-task001a-exact --non-interactive "node --import tsx docs/audits/split-expenses/06-task-001a-exact-fixture.audit.ts"`.
- Services: Auth and Firestore only.
- Endpoints: Auth `127.0.0.1:9099`; Firestore `127.0.0.1:8085`.
- Emulator lifecycle: **PASS** — clean shutdown; no production project, credentials, data, or deployment.
- Harness source: [06-task-001a-exact-fixture.audit.ts](06-task-001a-exact-fixture.audit.ts).
- Harness analysis: **PASS** — no IDE inspection errors.
- Final process result: **PASS** — exit code 0.

## Exact fixture manifest

The fixture was verified before financial and lifecycle scenarios proceeded.

| Item | Result |
| --- | --- |
| Published groups | 2: `task001a_exact_goa`, `task001a_exact_office` |
| Participants per group | A, B, C, D, E |
| Authenticated members | A and B only |
| Emulator UIDs | A: `xl4ZBbD50E607vnduxOS9YHkJw0u`; B: `ug6xMDIymq3mrvDjzmjK2zMpOnxE` |
| Invited-only members | C, D, E; all `pending`, no account UID |
| Member documents | 5 in each group |
| Initial committed transactions | 25 expenses in each group; 50 total |
| Transaction IDs | `task001a_exact_goa_tx_01` … `_25`; `task001a_exact_office_tx_01` … `_25` |
| Expense revisions | Revision 1 for every initial transaction |
| Expense receipts | 25 matching operation receipts per group |
| Initial financial revision | 25 per group |
| Published expense operations | 50 initial creates; immutable operation IDs were captured by the harness |

The two groups use the same five participant IDs and the same deterministic transaction pattern. The Auth emulator generated the two UIDs from the fixed synthetic Google subjects; no third authenticated identity was created.

## Independent integer-paise reconciliation

The harness independently calculated expected balances from the deterministic fixture inputs, then recalculated from repository rows and Firestore documents.

| Per group | A | B | C | D | E | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Payer totals (paise) | 234,000 | 216,000 | 0 | 0 | 0 | 450,000 |
| Allocated split totals (paise) | 90,000 | 90,000 | 90,000 | 90,000 | 90,000 | 450,000 |
| Net balance before settlements (paise) | 144,000 | 126,000 | -90,000 | -90,000 | -90,000 | 0 |

Status: **PASS** for both groups. The independent reference, owner repository projection, Firestore documents, and second client projection were equal. The unaffected Goa group retained all 25 active historical expenses after Office administrative deletion.

The audit does not claim server-side balance calculation. Firestore rules and the approved modified-client overpayment limitation remain unchanged.

## Client convergence and operation integrity

- **PASS** — owner and Bob used separate Firebase application contexts and separate IndexedDB repositories.
- **PASS** — Bob ingested the published group, member, and expense records through the actual decode/apply services; both groups converged to 25 expenses and equal balances.
- **PASS** — repeated publication of a captured expense operation ID left its cloud revision unchanged.
- **PASS** — causal receipts, revision 1 heads, empty initial parent ancestry, clean outbox, and no unresolved local conflicts were exercised or checked through the harness path.
- Resource claim: emulator document counts only; no production-consumption estimate.

## Lifecycle results

| Scenario | Status | Evidence |
| --- | --- | --- |
| Normal group publication and invitation claim | PASS | A/B active; C/D/E pending in both published groups |
| Last-member closure | PASS | B removed after zero-balance settlement; A became the last active authenticated member |
| Synchronization-blocked deletion | PARTIAL | A pending owner-only outbox mutation blocked closure, but the operation was later removed and the normal deletion journal completed; persistent blocking was not demonstrated here |
| Obsolete backup restoration | PARTIAL | Older local snapshot restore skipped a local tombstone and preserved an unrelated personal transaction; restoration of a previously published group after administrative cloud hard-delete was not exercised here |
| Administrative cloud deletion | PARTIAL | Lease-fenced cleanup purged subcollections and compacted a terminal root; it did not administratively hard-delete the root/tombstone |
| Missing-cloud-group recovery | NOT EVIDENCED | The harness injected `not_found` and an empty cleanup callback; this is not actual cloud deletion or membership-index evidence |

## Findings and remaining gaps

1. No defect was exposed by the exact fixture, paise reconciliation, client convergence, normal closure, or ordinary cleanup paths.
2. The classifications above are intentionally narrower than the exact run: it did not establish administrative hard-delete recovery, persistent synchronization blocking, or real missing-cloud index cleanup.
3. Personal-ledger boundary checks in the exact 50-transaction run were limited to preservation of an unrelated local transaction during backup reconciliation; the focused recovery audit adds actual settlement-link preservation through the ledger integration helpers.
4. This exact run did not cover split-method diversity or independent bidirectional financial synchronization; those are now covered by the separate [09-task-001a-bidirectional-result.md](09-task-001a-bidirectional-result.md) and [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md) audits. Physical Android multi-device behavior, browser runtime behavior, production Firebase usage, APK/AAB packaging, and deployment remain NOT RUN.

## Provenance

- Exact run output: successful stdout from the command above on the authoritative checkout.
- Existing supporting run: [05-task-001a-current-emulator-run.md](05-task-001a-current-emulator-run.md), 19/19, intentionally not repeated.
- Existing focused evidence: [01-financial-fixture.md](01-financial-fixture.md), [02-sync-convergence.md](02-sync-convergence.md), [03-lifecycle-recovery-deletion.md](03-lifecycle-recovery-deletion.md), and [04-evidence-index.md](04-evidence-index.md).
- No application, test implementation, dependency, Android configuration, website configuration, Firebase rule, production, commit, or push change was made.
