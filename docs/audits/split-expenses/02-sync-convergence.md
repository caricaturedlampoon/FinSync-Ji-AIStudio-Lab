# Synchronization and Convergence Audit

## Exact-run result

The dedicated exact-fixture harness passed against Auth and Firestore on loopback:

- two authenticated application contexts;
- separate owner and Bob IndexedDB repositories;
- group/member/expense publication through the actual outbox and Firebase publication services;
- 25 expenses per group before lifecycle transitions;
- Bob-side remote decode and repository application;
- equal transaction counts and independently recomputed paise balances;
- captured operation retry/idempotency left the cloud expense revision unchanged;
- clean outbox and no unresolved conflict remained at the convergence checkpoint.

Run details and the exact manifest are in [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md).

## Independent bidirectional result

The focused [09-task-001a-bidirectional.audit.ts](09-task-001a-bidirectional.audit.ts) run passed with two authenticated users using distinct Firebase/Auth contexts and distinct IndexedDB repositories. A and B independently created, edited, deleted, and retried financial operations; both exercised offline outbox work, concurrent stale-head conflict, server-head reconciliation, reconnect, and duplicate delivery. Canonical outbox publication and manual reconciliation converged both clients at main-group financial revision 11 with 11 receipts, five transaction records (three active and two deleted), equal integer-paise balances, zero pending/failed outbox entries, zero unresolved conflicts, and control-group isolation. The full result is in [09-task-001a-bidirectional-result.md](09-task-001a-bidirectional-result.md).

## Financial diversity result

The focused [10-task-001a-financial-diversity.audit.ts](10-task-001a-financial-diversity.audit.ts) run passed against isolated loopback Auth/Firestore. It used actual repository and publication services to exercise equal, exact, percentage, shares, and adjustment splits; multi-payer, selected-participant, invited-only allocations; one-paise rounding; expense edits and deletion; third-party, cash/account, Debt Ledger non-cash, proposed/rejected, and reversed settlement variants. Independent integer-paise reconciliation, conservation, eligibility/overpayment guards, historical integrity, personal-ledger preservation, revision/receipt continuity, and clean outbox all passed. Its full evidence is in [10-task-001a-financial-diversity-result.md](10-task-001a-financial-diversity-result.md).

## Boundaries

This is isolated emulator evidence only. It is not a physical Android multi-device result, production-consumption measurement, or server-side balance-enforcement claim. The earlier 19/19 run in [05-task-001a-current-emulator-run.md](05-task-001a-current-emulator-run.md) remains supporting evidence and was not repeated. The exact 25-expense-per-group fixture remains preserved in [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md); the focused bidirectional workload is not a replacement for that exact workload.
