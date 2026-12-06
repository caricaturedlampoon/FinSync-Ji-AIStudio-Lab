# Task 001A Financial Diversity Audit Result

## Disposition

**PASS** for the focused financial-diversity workload. This is isolated emulator evidence and does not replace the preserved exact 50-expense fixture. No application source, dependency, Firebase rule, Android, website, production, commit, or push change was made.

## Reproducible run

- Harness: [10-task-001a-financial-diversity.audit.ts](10-task-001a-financial-diversity.audit.ts).
- Command: `firebase.cmd emulators:exec --only auth,firestore --project demo-finsync-task001a-financial-diversity --non-interactive "node --import tsx docs/audits/split-expenses/10-task-001a-financial-diversity.audit.ts"`.
- Result: exit code 0; clean emulator shutdown.
- Endpoints: Auth `127.0.0.1:9099`; Firestore `127.0.0.1:8085`.
- Two authenticated Firebase/Auth contexts and distinct IndexedDB repositories were used: A and B.
- Fixture: one published group; A/B authenticated; C/D/E invited-only pending members.

## Financial coverage

The actual repository services exercised:

- Equal split with one-paise remainder and selected participants.
- Exact split with multiple payers and invited-only C/D allocations.
- Percentage split with 33.33/33.33/33.34 rounding.
- Shares split with 1:2:3 allocation and one-paise remainder.
- Adjustment split with positive, zero, and negative adjustments.
- Expense edits changing payer, amount, title, split mode, and allocations; created-at preservation and revision increments were checked.
- Expense deletion, including removal of its generated personal group posting while preserving an unrelated personal transaction.
- Third-party confirmed payment, cash/account-attributed payment, Debt Ledger `non_cash_adjustment`, proposed-to-rejected, and confirmed-to-reversed settlement states.

After every mutation, the harness compared actual repository records with an independently maintained model and independently recomputed integer-paise balances. It checked payer/split conservation, zero group invariant, safe-integer paise values, application reconciliation, and settlement state.

Final independent balances were A +10,666 paise, B +1,999 paise, C -10,122 paise, D -2,543 paise, E 0; total invariant 0 paise. Final active expense total was 42,350 paise across four active expenses. The repository contained five expense records including the deleted tombstone and four settlement records including rejected/reversed history.

## Cloud and personal-ledger evidence

- Cloud financial revision advanced to 14 with 14 contiguous operation receipts.
- Receipt metadata included operation IDs and payload hashes; owner outbox ended with pending 0 and failed 0.
- A and B converged through canonical publication/reconciliation services; the final independent balance maps matched.
- Personal-ledger projection preserved the unrelated personal transaction.
- Expense and supported settlement postings were created/updated/removed through `readGroupPosting`, `syncGroupExpenseToLedgerState`, and `syncGroupSettlementToLedgerState`; the receiver-originated non-cash settlement produced the Debt Ledger projection.
- No private Debt Ledger intent or contact ID was sent to the shared cloud payload.
- No claim is made that Firestore rules independently calculate balances; the accepted modified-client overpayment limitation remains unchanged.

## Unsupported/policy-rejected operations

These are not defects:

- A confirmed settlement of 15,124 paise against a 15,123-paise eligible cap was rejected by the financial policy and the repository.
- An invalid `crypto` settlement classification was rejected by schema policy.

## Findings and remaining gaps

- Financial split-method diversity, integer-paise accounting, conservation, settlement eligibility, overpayment prevention, historical integrity, personal-ledger boundaries, and supported settlement variations: **PASS**.
- Unsupported operations: **RECORDED_SEPARATELY**, as expected policy rejections.
- GE-001 remains a **CONFIRMED DEFECT** from the focused recovery/user-action audit; this run does not alter that classification.
- Mounted Android UI and authenticated browser runtime remain **NOT RUN**. Physical Android/AVD, APK/AAB, production Firebase, Hosting, deployment, and measured production consumption remain **NOT RUN**.
- The preserved exact 50-expense fixture and independent bidirectional audit remain separate evidence and were not repeated.
- No remediation was performed; stop for owner review before any application correction.
