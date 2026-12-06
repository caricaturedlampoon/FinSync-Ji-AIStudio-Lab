# Financial Fixture Audit

## Exact fixture result

The dedicated harness [06-task-001a-exact-fixture.audit.ts](06-task-001a-exact-fixture.audit.ts) created and verified:

- two published groups: `task001a_exact_goa` and `task001a_exact_office`;
- the same five participant IDs A/B/C/D/E in both groups;
- authenticated A and B only;
- invited-only pending C/D/E;
- exactly 25 initial committed expense transactions per group, 50 total;
- deterministic transaction IDs `<group>_tx_01` through `<group>_tx_25`;
- revision 1 and matching receipt evidence for every initial expense.

## Independent reconciliation

Per group, the independently constructed expected ledger and repository/cloud recalculation matched:

- payer totals: A 234,000 paise; B 216,000 paise;
- allocated totals: 90,000 paise for each member;
- net balances: A +144,000; B +126,000; C/D/E -90,000;
- group invariant: 0 paise.

Pre-sync owner state and post-sync Bob state were equal. The unaffected Goa group retained all 25 active expenses after Office deletion. See [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md).

The audit does not claim server-side balance calculation and preserves the approved modified-client overpayment limitation.
