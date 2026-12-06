# Task 001A Status

## Audit boundary

- Repository: `main` at `62a0112cde8a867dad4f2d7318f150457b7ff125`.
- Remote: `https://github.com/caricaturedlampoon/FinSync-Ji-Unified.git`.
- Scope: shared Group Expenses behavior against isolated loopback emulators.
- Application, dependency, Firebase rule, Android, website, production, commit, and push changes: none.
- Exact-run evidence: [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md).

## Scenario disposition

| Requested portion | Status | Evidence |
| --- | --- | --- |
| Five synthetic members | PASS | A/B/C/D/E in both exact published groups |
| Two authenticated users | PASS | Only emulator identities A and B |
| Three invited-only members | PASS | C/D/E pending in both groups |
| Two published groups | PASS | `task001a_exact_goa`, `task001a_exact_office` |
| 25 committed transactions per group | PASS | 25 initial expenses per group, 50 total |
| Independent integer-paise reconciliation | PASS | Reference, owner local, Firestore, and Bob local equality |
| Two-client convergence | PASS | Separate Firebase apps and IndexedDB repositories |
| Independent bidirectional financial synchronization | PASS | [09-task-001a-bidirectional-result.md](09-task-001a-bidirectional-result.md): independent A/B create/edit/delete, offline retry, revision conflict, duplicate delivery, and convergence |
| Normal membership lifecycle | PASS | Publication, invitation claim, membership transition |
| Last-member closure | PASS | Zero-balance settlement, B removal, A terminal close |
| Obsolete backup restoration | PARTIAL | Exact run covered local tombstone restore; focused run covered an older published backup after real cloud hard-delete |
| Synchronization-blocked deletion | PARTIAL | Exact run covered a temporary blocker; focused run reproduced repeated durable blocking |
| Administrative cloud deletion | PARTIAL | Exact run compacted a terminal root; focused run recursively hard-deleted the root/tombstone and descendants through emulator admin access |
| Missing-cloud reconciliation and index cleanup | PASS | Focused run used actual missing root lookup, real index deletion, and no republication |
| Ordinary user local purge after verified missing cloud + durable pending sync | FAIL (GE-001 confirmed defect) | Shared Android/Web dialog remains blocked by pending synchronization; no local-only action is reachable; direct repository purge is not UI evidence |
| Former-member local removal after acknowledged departure | FAIL (GE-003 confirmed defect) | Owner-provided Android evidence plus shared source trace: repository returns local_remove, but Keep Ledger uses an active-only viewer resolver; Complete Deletion preview succeeds, while identical execution error is not independently established |
| Financial split-method diversity and settlement variants | PASS | [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md): all supported split modes, rounding, multi-payer/selected/invited-only allocations, edits/deletion, settlements, independent paise reconciliation, and personal-ledger boundaries |

## Conclusion

The exact controlled fixture, independent bidirectional synchronization audit, and focused financial-diversity audit are reproducibly captured. The shared Android/Web action-path audit confirms GE-001: ordinary users cannot complete safe local removal of a previously published group after verified cloud deletion when durable synchronization remains pending. The former-member audit confirms GE-003: an acknowledged departed member cannot complete Keep Ledger local removal because historical identity resolution is active-only. GE-002 remains NOT REPRODUCED at service level, with mounted orchestration unverified. The owner accepted Task 001A on 2026-12-05 with these findings and limitations; it is closed as accepted evidence, not an unconditional PASS. Remediation planning is tracked in [TASK_001B.md](../../tasks/TASK_001B.md).
